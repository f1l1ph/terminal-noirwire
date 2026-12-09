import { describe, expect, it } from "vitest";
import { actionsOf, attentionOf } from "@/lib/transfer/attention";
import { deposit } from "@/lib/transfer/deposit";
import { returnKeyLeftover } from "@/lib/transfer/keyReturn";
import { depositKeyOnSolana } from "@/lib/transfer/leftover";
import { outcomeLine } from "@/lib/transfer/outcomeCopy";
import { RELAY_FEE, RENT_FEE, SPONSOR_FEE, makeWorld, type World } from "./transferWorld";

const ATOMS = 2_500_000n;
const AMOUNT = "2.5";

const resume = (world: World) => {
  const record = world.record()!;
  return { kind: "resume", id: record.id, atoms: record.atoms } as const;
};

/** A deposit service that signs the payment and then never answers. */
async function silentService(world: World) {
  world.depositSponsor.neverAnswers = true;
  const outcome = await deposit(world.env, { amount: AMOUNT });
  expect(outcome).toMatchObject({ status: "waiting" });
  return outcome;
}

/** The payment goes out behind the terminal's back, as the service that held its missing signature may do. */
function sentBehindItsBack(world: World) {
  const posted = world.depositSponsor.posted[0];
  world.sponsorFundEffect(ATOMS)();
  world.solana.statuses.set("behind", { err: null, confirmationStatus: "finalized" });
  world.solana.touch(world.keyAccount, {
    signature: "behind",
    keys: [world.keyAccount],
    programs: [],
    changes: [],
    message: posted.serializeMessage(),
  });
}

describe("a payment handed to the deposit service that never answers", () => {
  it("is journaled before it is posted, with the message the wallet signed", async () => {
    const world = makeWorld();
    await silentService(world);
    const record = world.record()!;
    expect(record.sends).toEqual([]);
    expect(record.depositKey).toBe(world.depositKey.publicKey.toBase58());
    expect(record.pendingFund).toMatchObject({
      message: Buffer.from(world.depositSponsor.posted[0].serializeMessage()).toString("base64"),
    });
    expect(world.events).toEqual(["sign", "journal:record"]);
    expect(world.solana.sent).toEqual([]);
  });

  it("blocks a second deposit, however it is asked, while the record is open", async () => {
    const world = makeWorld();
    const first = await silentService(world);
    expect((first as { message: string }).message).toMatch(/do not deposit again/);
    expect(await deposit(world.env, { amount: AMOUNT, intent: { kind: "new" } })).toMatchObject({
      status: "refused",
      reason: "unfinished-operation",
    });
    expect(await deposit(world.env, { amount: "3" })).toMatchObject({
      status: "refused",
      reason: "unfinished-operation",
    });
    expect(world.depositSponsor.sponsorCalls).toBe(1);
    expect(world.signed).toHaveLength(1);
    const record = world.record()!;
    const attention = attentionOf(record, null, [record]);
    expect(attention).toMatchObject({ awaitingAnswer: true, returnable: false });
    expect(actionsOf(attention)).not.toContain("return");
  });

  it("carries on at the key's move once the payment is seen on chain, and never posts or signs again", async () => {
    const world = makeWorld();
    await silentService(world);
    sentBehindItsBack(world);
    world.solana.script({ fate: "land", effect: world.keyRelayEffect(ATOMS) });
    world.rollup.script({ fate: "land", effect: world.depositEffect(ATOMS) });
    const outcome = await deposit(world.env, { amount: AMOUNT, intent: resume(world) });
    expect(outcome).toMatchObject({ status: "done", atoms: ATOMS });
    expect(world.depositSponsor.sponsorCalls).toBe(1);
    expect(world.signed).toHaveLength(1);
    expect(world.events.filter((event) => event === "sign")).toHaveLength(1);
    expect(world.solana.sent).toHaveLength(1);
    expect(world.payments.deposits).toBe(1);
    expect(world.rows.size).toBe(0);
  });

  it("writes the found payment down under its real signature, as the funding send", async () => {
    const world = makeWorld();
    await silentService(world);
    sentBehindItsBack(world);
    world.solana.swallowAll();
    await deposit(world.env, { amount: AMOUNT, intent: resume(world) });
    const record = world.record()!;
    expect(record.pendingFund).toBeUndefined();
    expect(record.sends[0]).toMatchObject({ signature: "behind", leg: "sponsor-fund" });
    expect(attentionOf(record, null, [record]).returnable).toBe(true);
  });

  it("keeps waiting while the payment could still be sent, and sends nothing", async () => {
    const world = makeWorld();
    await silentService(world);
    const again = await deposit(world.env, { amount: AMOUNT, intent: resume(world) });
    expect(again).toMatchObject({ status: "waiting" });
    expect(world.record()?.pendingFund).toBeDefined();
    expect(world.solana.sent).toEqual([]);
    expect(world.depositSponsor.sponsorCalls).toBe(1);
  });

  it("keeps waiting when the history cannot be read, never taking it as empty", async () => {
    const world = makeWorld();
    await silentService(world);
    world.solana.height += 400;
    world.solana.expireAllBlockhashes();
    world.solana.historyFails = true;
    expect(await deposit(world.env, { amount: AMOUNT, intent: resume(world) })).toMatchObject({
      status: "waiting",
    });
    expect(world.record()?.pendingFund).toBeDefined();
  });

  it("closes as never sent once the payment can no longer land, and then a new deposit is possible", async () => {
    const world = makeWorld();
    await silentService(world);
    world.solana.height += 400;
    world.solana.expireAllBlockhashes();
    const first = await deposit(world.env, { amount: AMOUNT, intent: resume(world) });
    expect(first).toMatchObject({ status: "waiting" });
    expect(world.record()?.pendingFund?.absentSince).toBeDefined();
    world.clock.t += 30_000;
    expect(await deposit(world.env, { amount: AMOUNT, intent: resume(world) })).toMatchObject({
      status: "waiting",
    });
    expect(world.rows.size).toBe(1);
    world.clock.t += 31_000;
    const closed = await deposit(world.env, { amount: AMOUNT, intent: resume(world) });
    expect(closed).toMatchObject({ status: "refused", reason: "send-failed" });
    expect(outcomeLine("deposit", closed, 6).text).toMatch(/Nothing moved/);
    expect(world.rows.size).toBe(0);
    world.depositSponsor.neverAnswers = false;
    expect(await deposit(world.env, { amount: AMOUNT, intent: { kind: "new" } })).not.toMatchObject(
      {
        reason: "unfinished-operation",
      },
    );
  });

  it("offers Return to wallet for USDC that reaches the key after the payment was closed as never sent", async () => {
    const world = makeWorld();
    await silentService(world);
    world.solana.height += 400;
    world.solana.expireAllBlockhashes();
    await deposit(world.env, { amount: AMOUNT, intent: resume(world) });
    world.clock.t += 61_000;
    expect(await deposit(world.env, { amount: AMOUNT, intent: resume(world) })).toMatchObject({
      reason: "send-failed",
    });
    expect(world.rows.size).toBe(0);
    world.depositSponsor.neverAnswers = false;
    world.solana.setToken(world.keyAccount, ATOMS + RELAY_FEE);
    expect(await depositKeyOnSolana(world.env)).toBe(ATOMS + RELAY_FEE);
    world.solana.script({ fate: "land", effect: world.sponsorReturnEffect() });
    const returned = await returnKeyLeftover(world.env);
    expect(returned).toMatchObject({ status: "done" });
    expect(world.depositSponsor.returnCalls).toBe(1);
    expect(world.solana.token(world.keyAccount)).toBe(0n);
    expect(world.events.filter((event) => event === "sign")).toHaveLength(1);
  });

  it("is not closed while the blockhash has expired but the finalized chain is not yet well past it", async () => {
    const world = makeWorld();
    await silentService(world);
    world.solana.height += 10;
    world.solana.expireAllBlockhashes();
    expect(await deposit(world.env, { amount: AMOUNT, intent: resume(world) })).toMatchObject({
      status: "waiting",
    });
    expect(world.record()?.pendingFund).toBeDefined();
  });
});

describe("looking for a payment among a key's history", () => {
  /** `count` unrelated transfers to the key's token account, each newer than what is already there. */
  const dust = (world: World, count: number, slot = 5_000) => {
    for (let at = 0; at < count; at += 1) {
      world.solana.touch(world.keyAccount, {
        signature: `dust-${slot}-${at}`,
        keys: [world.keyAccount],
        programs: [],
        changes: [],
      });
      const entries = world.solana.history.get(world.keyAccount.toBase58())!;
      entries[0].slot = slot;
    }
  };
  const expire = (world: World) => {
    world.solana.height += 400;
    world.solana.expireAllBlockhashes();
  };
  const check = (world: World) => deposit(world.env, { amount: AMOUNT, intent: resume(world) });

  it("keeps waiting, and closes nothing, when the body of the payment's own transaction cannot be read", async () => {
    const world = makeWorld();
    await silentService(world);
    sentBehindItsBack(world);
    const entries = world.solana.history.get(world.keyAccount.toBase58())!;
    entries[0].unreadable = true;
    expire(world);
    expect(await check(world)).toMatchObject({ status: "waiting" });
    expect(world.record()?.pendingFund).toBeDefined();
    expect(world.rows.size).toBe(1);
    entries[0].unreadable = undefined;
    await check(world);
    expect(world.record()?.sends[0]).toMatchObject({ signature: "behind", leg: "sponsor-fund" });
    expect(world.record()?.pendingFund).toBeUndefined();
  });

  it("finds a payment buried under more than 500 later transfers, across a few checks that each read a bounded part", async () => {
    const world = makeWorld();
    await silentService(world);
    sentBehindItsBack(world);
    dust(world, 650);
    expire(world);
    const reads = world.solana.historyReads.pages;
    expect(await check(world)).toMatchObject({ status: "waiting" });
    expect(world.solana.historyReads.pages - reads).toBeLessThanOrEqual(3);
    const first = world.record()!.pendingFund!.cursor;
    expect(first).toBeDefined();
    expect(await check(world)).toMatchObject({ status: "waiting" });
    const second = world.record()!.pendingFund!.cursor;
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
    await check(world);
    expect(world.record()?.sends[0]).toMatchObject({ signature: "behind", leg: "sponsor-fund" });
    expect(world.record()?.pendingFund).toBeUndefined();
    expect(world.depositSponsor.sponsorCalls).toBe(1);
  });

  it("concludes absence only after the walk passes the slot the payment could first land in, with everything read", async () => {
    const world = makeWorld();
    await silentService(world);
    dust(world, 5, 10);
    dust(world, 450, 5_000);
    expire(world);
    expect(await check(world)).toMatchObject({ status: "waiting" });
    expect(world.record()?.pendingFund?.cursor).toBeDefined();
    expect(world.rows.size).toBe(1);
    expect(await check(world)).toMatchObject({ status: "waiting" });
    expect(world.record()?.pendingFund?.absentSince).toBeDefined();
    expect(world.record()?.pendingFund?.cursor).toBeUndefined();
    world.clock.t += 61_000;
    expect(await check(world)).toMatchObject({ status: "waiting" });
    expect(world.rows.size).toBe(1);
    expect(await check(world)).toMatchObject({ status: "refused", reason: "send-failed" });
    expect(world.rows.size).toBe(0);
  });

  it("does not close a payment the first scan missed because the node's index lagged, once a second scan a minute later finds it", async () => {
    const world = makeWorld();
    await silentService(world);
    expire(world);
    expect(await check(world)).toMatchObject({ status: "waiting" });
    expect(world.record()?.pendingFund?.absentSince).toBeDefined();
    sentBehindItsBack(world);
    world.clock.t += 61_000;
    await check(world);
    expect(world.record()?.sends[0]).toMatchObject({ signature: "behind", leg: "sponsor-fund" });
    expect(world.record()?.pendingFund).toBeUndefined();
  });

  it("reads the history finalized, so a payment only seen at a lower commitment is not yet taken as landed or absent", async () => {
    const world = makeWorld();
    await silentService(world);
    expire(world);
    await check(world);
    expect(world.solana.historyCommitments.length).toBeGreaterThan(0);
    expect(new Set(world.solana.historyCommitments)).toEqual(new Set(["finalized"]));
  });

  it("drops a cursor the node no longer knows on the second miss, and rescans from the newest", async () => {
    const world = makeWorld();
    await silentService(world);
    sentBehindItsBack(world);
    expire(world);
    await world.env.journal.patchPendingFund(world.owner, world.record()!.id, {
      cursor: "dropped-signature",
    });
    expect(await check(world)).toMatchObject({ status: "waiting" });
    expect(world.record()?.pendingFund).toMatchObject({
      cursor: "dropped-signature",
      cursorMisses: 1,
    });
    await check(world);
    expect(world.record()?.sends[0]).toMatchObject({ signature: "behind", leg: "sponsor-fund" });
    expect(world.record()?.pendingFund).toBeUndefined();
  });

  it("drops a cursor that returns nothing past it on the second miss, and the rescan then decides", async () => {
    const world = makeWorld();
    await silentService(world);
    dust(world, 3, 5_000);
    expire(world);
    await world.env.journal.patchPendingFund(world.owner, world.record()!.id, {
      cursor: "dust-5000-0",
    });
    expect(await check(world)).toMatchObject({ status: "waiting" });
    expect(world.record()?.pendingFund?.cursorMisses).toBe(1);
    expect(await check(world)).toMatchObject({ status: "waiting" });
    expect(world.record()?.pendingFund?.cursor).toBeUndefined();
    expect(world.record()?.pendingFund?.cursorMisses).toBeUndefined();
    expect(world.record()?.pendingFund?.absentSince).toBeDefined();
  });

  it("does not conclude absence from a history it could not finish reading", async () => {
    const world = makeWorld();
    await silentService(world);
    dust(world, 250, 5_000);
    const entries = world.solana.history.get(world.keyAccount.toBase58())!;
    entries[120].unreadable = true;
    expire(world);
    expect(await check(world)).toMatchObject({ status: "waiting" });
    expect(await check(world)).toMatchObject({ status: "waiting" });
    expect(world.rows.size).toBe(1);
  });
});

describe("the quote the owner saw", () => {
  const quote = (
    over: Partial<Record<"sponsorFeeAtoms" | "setupFeeAtoms" | "relayFeeAtoms", bigint>> = {},
  ) => ({
    sponsorFeeAtoms: SPONSOR_FEE,
    setupFeeAtoms: RENT_FEE,
    relayFeeAtoms: RELAY_FEE,
    ...over,
  });

  it("is honoured when nothing changed", async () => {
    const world = makeWorld();
    world.sponsoredDepositLands(ATOMS);
    expect(await deposit(world.env, { amount: AMOUNT, quote: quote() })).toMatchObject({
      status: "done",
    });
  });

  it("refuses, without asking the wallet or the service, when any fee differs", async () => {
    for (const change of [
      { sponsorFeeAtoms: SPONSOR_FEE - 1n },
      { setupFeeAtoms: 0n },
      { relayFeeAtoms: RELAY_FEE + 1n },
    ]) {
      const world = makeWorld();
      const outcome = await deposit(world.env, { amount: AMOUNT, quote: quote(change) });
      expect(outcome).toMatchObject({ status: "refused", reason: "quote-changed" });
      expect(outcomeLine("deposit", outcome, 6).text).toBe(
        "The fees changed since you looked. Check the new total and press Deposit again. Nothing was sent.",
      );
      expect(world.events).toEqual([]);
      expect(world.depositSponsor.sponsorCalls).toBe(0);
      expect(world.rows.size).toBe(0);
    }
  });

  it("refuses when the service raised its fee after the quote, and when the key's account appeared", async () => {
    const raised = makeWorld();
    raised.depositSponsor.feeAtoms = SPONSOR_FEE;
    const stale = quote({ sponsorFeeAtoms: SPONSOR_FEE - 10_000n });
    expect(await deposit(raised.env, { amount: AMOUNT, quote: stale })).toMatchObject({
      reason: "quote-changed",
    });
    const existing = makeWorld();
    existing.solana.setToken(existing.keyAccount, 0n);
    expect(await deposit(existing.env, { amount: AMOUNT, quote: quote() })).toMatchObject({
      reason: "quote-changed",
    });
    expect(existing.events).toEqual([]);
  });
});
