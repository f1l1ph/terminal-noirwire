import { describe, expect, it } from "vitest";
import { PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM } from "@/lib/transfer/tokenAccounts";
import { actionsOf, attentionOf, awaitsFinality } from "@/lib/transfer/attention";
import { deposit } from "@/lib/transfer/deposit";
import { DepositSponsorError } from "@/lib/transfer/depositSponsor";
import { isKeyUnwind } from "@/lib/transfer/journal";
import { returnKeyLeftover } from "@/lib/transfer/keyReturn";
import { returnToWallet } from "@/lib/transfer/returnToWallet";
import { sponsoredRefusal } from "@/lib/transfer/sponsored";
import { finishCompleted } from "@/lib/transfer/withdraw";
import { RELAY_FEE, RENT_FEE, SPONSOR_FEE, USDC, makeWorld, type World } from "./transferWorld";

const ATOMS = 2_500_000n;
const AMOUNT = "2.5";

/** A sponsored deposit whose seat step the program refused for good, with every send only confirmed, so its record stays: the USDC is in the key's rollup balance. */
async function stuckInRollup(world: World) {
  world.solana.script(
    { fate: "land", effect: world.sponsorFundEffect(ATOMS), commitment: "confirmed" },
    { fate: "land", effect: world.keyRelayEffect(ATOMS), commitment: "confirmed" },
  );
  world.rollup.script({ fate: "fail", code: 6150 });
  const outcome = await deposit(world.env, { amount: AMOUNT });
  expect(outcome).toMatchObject({ status: "stranded", recordKept: true });
  return world.record()!;
}

const intentOf = (record: { id: string; atoms: string }) => ({
  intent: { id: record.id, atoms: record.atoms },
});

/** Every send the node has taken is now finalized, and the background look closes what is complete. */
async function finalizeAll(world: World) {
  for (const signature of world.solana.sent) {
    world.solana.statuses.set(signature, { err: null, confirmationStatus: "finalized" });
  }
  await finishCompleted(world.env);
}

const unwindRecord = (world: World) => [...world.rows.values()].find(isKeyUnwind);

describe("returning what the deposit key holds in the rollup", () => {
  it("is offered for a deposit the program refused, and needs no wallet", async () => {
    const world = makeWorld();
    const record = await stuckInRollup(world);
    expect(actionsOf(attentionOf(record, null, [record], true))).toEqual(
      expect.arrayContaining(["resume", "return"]),
    );
    expect(world.events.filter((event) => event === "sign")).toHaveLength(1);
  });

  it("withdraws from the key's rollup balance with the fee taken inside the rollup, then pays the wallet through the sponsor", async () => {
    const world = makeWorld();
    const record = await stuckInRollup(world);
    world.solana.script(
      { fate: "land", effect: world.keyWithdrawEffect(ATOMS) },
      { fate: "land", effect: world.sponsorReturnEffect() },
    );
    const outcome = await returnToWallet(world.env, intentOf(record));
    expect(outcome).toMatchObject({ status: "done", atoms: ATOMS - RELAY_FEE });
    expect(world.payments.withdrawals).toBe(1);
    expect(world.payments.lastWithdraw).toMatchObject({ atoms: ATOMS, feeBalance: "ephemeral" });
    expect(world.payments.lastWithdraw?.owner.equals(world.depositKey.publicKey)).toBe(true);
    expect(world.depositSponsor.returnCalls).toBe(1);
    expect(world.events.filter((event) => event === "sign")).toHaveLength(1);
    expect(world.solana.token(world.wallet)).toBe(
      100n * USDC - ATOMS - RELAY_FEE - SPONSOR_FEE - RENT_FEE + ATOMS - RELAY_FEE,
    );
    const [withdrawRaw, returnRaw] = world.solana.rawSent
      .slice(-2)
      .map((raw) => Transaction.from(raw));
    const signers = (transaction: Transaction) =>
      transaction.signatures
        .filter((entry) => entry.signature !== null)
        .map((entry) => entry.publicKey.toBase58())
        .sort();
    expect(signers(withdrawRaw)).toEqual(
      [world.relay.sponsor.toBase58(), world.depositKey.publicKey.toBase58()].sort(),
    );
    expect(signers(returnRaw)).toEqual(
      [
        world.depositSponsorSigner.publicKey.toBase58(),
        world.depositKey.publicKey.toBase58(),
      ].sort(),
    );
    await finalizeAll(world);
    expect(world.rows.size).toBe(0);
  });

  it("journals the withdrawal before sending it, under its own record, and resumes between the legs without sending it again", async () => {
    const world = makeWorld();
    const record = await stuckInRollup(world);
    world.solana.script({ fate: "land", effect: world.keyWithdrawEffect(ATOMS) });
    world.depositSponsor.failWith = new DepositSponsorError(
      "UNAVAILABLE",
      "Deposits are paused for a moment. Try again later. Nothing was sent.",
    );
    const stopped = await returnToWallet(world.env, intentOf(record));
    expect(stopped).toMatchObject({ status: "refused", reason: "sponsor-unavailable" });
    const unwind = unwindRecord(world)!;
    expect(unwind.sends[0]).toMatchObject({ leg: "key-withdraw", moved: ATOMS.toString() });
    expect(unwind.depositKey).toBe(world.depositKey.publicKey.toBase58());
    expect(awaitsFinality(unwind)).toBe(false);
    await finishCompleted(world.env);
    expect(unwindRecord(world)).toBeDefined();
    expect(world.rows.size).toBe(2);

    world.depositSponsor.failWith = null;
    world.solana.script({ fate: "land", effect: world.sponsorReturnEffect() });
    const resumed = await returnToWallet(world.env, intentOf(unwind));
    expect(resumed).toMatchObject({ status: "done" });
    expect(world.payments.withdrawals).toBe(1);
    expect(new Set(world.solana.sent).size).toBe(4);
    await finalizeAll(world);
    expect(world.rows.size).toBe(0);
  });

  it("after the withdrawal was sent but not yet seen: judged first, never sent twice, and carried on once it landed", async () => {
    const world = makeWorld();
    const record = await stuckInRollup(world);
    world.solana.swallowAll();
    expect(await returnToWallet(world.env, intentOf(record))).toMatchObject({ status: "waiting" });
    world.solana.clearPlans();
    const unwind = unwindRecord(world)!;
    expect(await returnToWallet(world.env, intentOf(unwind))).toMatchObject({ status: "waiting" });
    expect(world.payments.withdrawals).toBe(1);
    expect(new Set(world.solana.sent).size).toBe(3);
    world.keyWithdrawEffect(ATOMS)();
    world.solana.statuses.set(unwind.sends[0].signature, {
      err: null,
      confirmationStatus: "finalized",
    });
    world.solana.script({ fate: "land", effect: world.sponsorReturnEffect() });
    expect(await returnToWallet(world.env, intentOf(unwind))).toMatchObject({ status: "done" });
    expect(world.payments.withdrawals).toBe(1);
    expect(new Set(world.solana.sent).size).toBe(4);
  });

  it("waits while the withdrawal's USDC has not reached the key, and sends the return only once it has", async () => {
    const world = makeWorld();
    const record = await stuckInRollup(world);
    world.solana.script({
      fate: "land",
      effect: world.keyWithdrawEffect(ATOMS, { settled: false }),
    });
    const waited = await returnToWallet(world.env, intentOf(record));
    expect(waited).toMatchObject({ status: "waiting" });
    expect(world.depositSponsor.returnCalls).toBe(0);
    world.settleKeyWithdrawal(ATOMS);
    world.solana.script({ fate: "land", effect: world.sponsorReturnEffect() });
    expect(await returnToWallet(world.env, intentOf(unwindRecord(world)!))).toMatchObject({
      status: "done",
    });
    expect(world.payments.withdrawals).toBe(1);
  });

  it("returns what is left when no record is open", async () => {
    const world = makeWorld();
    world.delegateKey(ATOMS);
    world.solana.script(
      { fate: "land", effect: world.keyWithdrawEffect(ATOMS) },
      { fate: "land", effect: world.sponsorReturnEffect() },
    );
    expect(await returnKeyLeftover(world.env)).toMatchObject({ status: "done" });
    expect(world.payments.withdrawals).toBe(1);
    expect(world.events.filter((event) => event === "sign")).toHaveLength(0);
  });

  it("refuses to start while another transfer is open, and when the key holds nothing", async () => {
    const open = makeWorld();
    await stuckInRollup(open);
    expect(await returnKeyLeftover(open.env)).toMatchObject({
      status: "refused",
      reason: "unfinished-operation",
    });
    const empty = makeWorld();
    empty.delegateKey(0n);
    expect(await returnKeyLeftover(empty.env)).toMatchObject({
      status: "refused",
      reason: "key-empty",
    });
    expect(empty.solana.sent).toEqual([]);
  });

  it("refuses a balance below what the gasless service moves", async () => {
    const world = makeWorld();
    world.delegateKey(400_000n);
    expect(await returnKeyLeftover(world.env)).toMatchObject({
      status: "refused",
      reason: "below-minimum",
    });
    expect(world.payments.withdrawals).toBe(0);
  });

  it("stops when the fee service cannot build the withdrawal, with the USDC still in the key's rollup balance", async () => {
    const world = makeWorld();
    const record = await stuckInRollup(world);
    world.payments.failWith = new Error("down");
    await expect(returnToWallet(world.env, intentOf(record))).rejects.toThrow();
    expect(world.solana.sent).toHaveLength(2);
    expect(world.rollup.token(world.keyAccount)).toBe(ATOMS);
  });
});

describe("the key's withdrawal with the fee inside the rollup", () => {
  const judged = async (
    world: World,
    plan: Parameters<typeof sponsoredRefusal>[2],
    ask: { feeBalance?: "base" | "ephemeral"; atoms?: bigint } = { feeBalance: "ephemeral" },
  ) => {
    const built = await world.payments.withdraw({
      owner: world.depositKey.publicKey,
      mint: world.pins.mint,
      validator: world.pins.validator,
      atoms: ask.atoms ?? ATOMS,
      feeBalance: ask.feeBalance,
    });
    return sponsoredRefusal(
      {
        owner: world.depositKey.publicKey,
        mint: world.pins.mint,
        validator: world.pins.validator,
        relay: world.relay,
      },
      built,
      plan,
    );
  };
  const ephemeral = { kind: "withdraw", atoms: ATOMS, feeBalance: "ephemeral" } as const;

  it("refuses the fee sent to any other queue, or a fee other than the pinned one", async () => {
    const world = makeWorld();
    const feeTaking = (instruction: TransactionInstruction) => instruction.data[0] === 37;
    world.payments.change = (instructions) =>
      instructions.map((instruction) =>
        feeTaking(instruction)
          ? new TransactionInstruction({
              ...instruction,
              keys: [
                ...instruction.keys.slice(0, -1),
                { pubkey: PublicKey.unique(), isSigner: false, isWritable: false },
              ],
            })
          : instruction,
      );
    expect(await judged(world, ephemeral)).toHaveProperty("refusal");
    world.payments.change = (instructions) =>
      instructions.map((instruction) => {
        if (!feeTaking(instruction)) return instruction;
        const data = Buffer.from(instruction.data);
        data.writeBigUInt64LE(RELAY_FEE * 2n, data.length - 8);
        return new TransactionInstruction({ ...instruction, data });
      });
    expect(await judged(world, ephemeral)).toHaveProperty("refusal");
    world.payments.change = null;
    expect(await judged(world, ephemeral)).toHaveProperty("verified");
  });

  it("accepts the fee-taking shuttle withdrawal, with no payment on Solana", async () => {
    const world = makeWorld();
    const result = await judged(world, ephemeral);
    expect(result).toHaveProperty("verified");
    const transaction = (result as { verified: { transaction: Transaction } }).verified.transaction;
    expect(
      transaction.instructions.some((instruction) => instruction.programId.equals(TOKEN_PROGRAM)),
    ).toBe(false);
  });

  it("refuses one that also takes the relay fee on Solana, or any other payment", async () => {
    const world = makeWorld();
    expect(await judged(world, ephemeral, { feeBalance: "base" })).toMatchObject({
      refusal: expect.stringMatching(/payment on Solana/),
    });
    world.payments.change = (instructions) => [...instructions.slice(1), instructions[0]];
    expect(await judged(world, { kind: "withdraw", atoms: ATOMS })).toHaveProperty("refusal");
  });

  it("refuses a different amount, a missing instruction and an unleading base fee", async () => {
    const world = makeWorld();
    expect(
      await judged(world, ephemeral, { feeBalance: "ephemeral", atoms: ATOMS + 1n }),
    ).toHaveProperty("refusal");
    world.payments.change = (instructions) => instructions.slice(0, -1);
    expect(await judged(world, ephemeral)).toHaveProperty("refusal");
    world.payments.change = null;
    expect(
      await judged(world, { kind: "withdraw", atoms: ATOMS }, { feeBalance: "ephemeral" }),
    ).toMatchObject({
      refusal: expect.stringMatching(/does not start with exactly the relay fee/),
    });
  });
});
