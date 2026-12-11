import {
  createClosePermissionInstruction,
  permissionPdaFromAccount,
} from "@magicblock-labs/ephemeral-rollups-sdk";
import { Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { withComputeBudget } from "@/lib/transfer/computeBudget";
import { signableRefusal, type ShapeContext } from "@/lib/transfer/guard";
import { balanceAccount } from "@/lib/transfer/operation";
import { withdraw } from "@/lib/transfer/withdraw";
import { RELAY_FEE, USDC, makeWorld, type World } from "./transferWorld";

const ATOMS = 2_500_000n;
const FREE = 5n * USDC;

const ask = (world: World, intent?: { kind: "resume"; id: string; atoms: string }) =>
  withdraw(world.env, { amount: "2.5", freeCollateral: FREE, intent });

const permissionOf = (world: World) => permissionPdaFromAccount(balanceAccount(world.env));

const makePrivate = (world: World) => world.solana.setToken(permissionOf(world), 0n);

const closeEffect = (world: World) => () =>
  world.solana.accounts.delete(permissionOf(world).toBase58());

const closeIx = (owner: PublicKey, balance: PublicKey) =>
  createClosePermissionInstruction({
    payer: owner,
    authority: [owner, true],
    permissionedAccount: [balance, false],
  });

/** A private owner balance, and a withdrawal whose close, seat step and Solana step all land. */
function privateWorld(): World {
  const world = makeWorld();
  world.delegate(0n);
  world.fund({ onSolana: RELAY_FEE });
  makePrivate(world);
  world.solana.script(
    { fate: "land", effect: closeEffect(world) },
    { fate: "land", effect: world.shuttleEffect(ATOMS) },
  );
  world.rollup.script({ fate: "land", effect: world.seatEffect(ATOMS) });
  return world;
}

describe("a withdrawal from a private owner balance", () => {
  it("closes the permission account first, then withdraws as usual", async () => {
    const world = privateWorld();
    const outcome = await ask(world);
    expect(outcome).toMatchObject({ status: "done", atoms: ATOMS });
    expect(world.solana.rawSent).toHaveLength(2);
    const close = Transaction.from(world.solana.rawSent[0]);
    const owner = world.keypair.publicKey;
    const expected = closeIx(owner, balanceAccount(world.env));
    expect(
      close.instructions.some(
        (ix) =>
          ix.programId.equals(expected.programId) &&
          Buffer.from(ix.data).equals(Buffer.from(expected.data)),
      ),
    ).toBe(true);
    expect(world.events.filter((event) => event === "sign")).toHaveLength(3);
    expect(world.solana.accounts.has(permissionOf(world).toBase58())).toBe(false);
    expect(world.solana.token(world.wallet)).toBe(ATOMS);
    expect(world.rows.size).toBe(0);
  });

  it("waits on a close still pending from an earlier run and signs no second one", async () => {
    const world = makeWorld();
    world.delegate(0n);
    world.fund({ onSolana: RELAY_FEE });
    makePrivate(world);
    world.solana.swallowAll();
    expect(await ask(world)).toMatchObject({ status: "waiting" });
    const record = world.record()!;
    const signs = world.events.filter((event) => event === "sign").length;
    const sent = world.solana.rawSent.length;
    const again = await ask(world, { kind: "resume", id: record.id, atoms: record.atoms });
    expect(again).toMatchObject({ status: "waiting" });
    expect(world.events.filter((event) => event === "sign")).toHaveLength(signs);
    expect(world.solana.rawSent).toHaveLength(sent);
    expect(world.rollup.sent).toHaveLength(0);
  });

  it("refuses a balance delegated elsewhere before the owner pays for a close", async () => {
    const world = privateWorld();
    world.delegate(0n, Keypair.generate().publicKey);
    const outcome = await ask(world);
    expect(outcome).toMatchObject({ status: "refused", reason: "delegated-elsewhere" });
    expect(world.solana.rawSent).toHaveLength(0);
    expect(world.events).not.toContain("sign");
  });

  it("judges a missing token account's setup by its own send, not by a landed close", async () => {
    const world = makeWorld();
    world.fund({ onSolana: RELAY_FEE });
    await world.env.journal.record(world.owner, {
      id: "old",
      kind: "withdraw",
      atoms: ATOMS.toString(),
      step: "withdraw",
      sends: [
        {
          signature: "closeSig",
          lastValidBlockHeight: 10_000,
          status: "finalized",
          before: "0",
          moved: "0",
        },
      ],
    });
    world.solana.statuses.set("closeSig", { err: null, confirmationStatus: "finalized" });
    world.solana.script({ fate: "fail" });
    const outcome = await ask(world, { kind: "resume", id: "old", atoms: ATOMS.toString() });
    expect(outcome).toMatchObject({ status: "refused", reason: "send-failed" });
    expect(world.solana.rawSent).toHaveLength(1);
    expect(world.rollup.sent).toHaveLength(0);
  });

  it("refuses with nothing sent when the wallet holds too little SOL for the fee", async () => {
    const world = privateWorld();
    world.solana.lamportsOf.set(world.owner, 100);
    const outcome = await ask(world);
    expect(outcome).toMatchObject({ status: "refused", reason: "insufficient-sol" });
    expect(world.solana.rawSent).toHaveLength(0);
    expect(world.rollup.sent).toHaveLength(0);
  });

  it("refuses with nothing sent when Solana cannot say whether the balance is private", async () => {
    const world = privateWorld();
    const read = world.solana.getAccountInfo.bind(world.solana);
    const permission = permissionOf(world).toBase58();
    world.solana.getAccountInfo = async (address: PublicKey) => {
      if (address.toBase58() === permission) throw new Error("node unavailable");
      return read(address);
    };
    const outcome = await ask(world);
    expect(outcome).toMatchObject({ status: "refused", reason: "rollup-unreadable" });
    expect(world.solana.rawSent).toHaveLength(0);
    expect(world.rollup.sent).toHaveLength(0);
  });
});

describe("a withdrawal from a public owner balance", () => {
  it("sends no close and behaves as before", async () => {
    const world = makeWorld();
    world.delegate(0n);
    world.fund({ onSolana: RELAY_FEE });
    world.rollup.script({ fate: "land", effect: world.seatEffect(ATOMS) });
    world.solana.script({ fate: "land", effect: world.shuttleEffect(ATOMS) });
    expect(await ask(world)).toMatchObject({ status: "done", atoms: ATOMS });
    expect(world.solana.rawSent).toHaveLength(1);
    expect(world.events.filter((event) => event === "sign")).toHaveLength(2);
  });
});

describe("the transaction that makes an owner's balance public", () => {
  const context = (world: World): ShapeContext => ({
    pins: world.pins,
    owner: world.keypair.publicKey,
    token: world.token,
  });
  const txOf = (payer: PublicKey, instructions: ReturnType<typeof closeIx>[]) =>
    new Transaction({
      feePayer: payer,
      blockhash: PublicKey.default.toBase58(),
      lastValidBlockHeight: 1,
    }).add(...instructions);
  const refusal = (world: World, payer: PublicKey, instructions: ReturnType<typeof closeIx>[]) =>
    signableRefusal(context(world), txOf(payer, instructions), { kind: "balance-public" });

  it("accepts the exact close", async () => {
    const world = makeWorld();
    const owner = world.keypair.publicKey;
    const close = closeIx(owner, balanceAccount(world.env));
    expect(await refusal(world, owner, withComputeBudget([close]))).toBeNull();
  });

  it("refuses a close of another account's permission", async () => {
    const world = makeWorld();
    const owner = world.keypair.publicKey;
    const other = closeIx(owner, Keypair.generate().publicKey);
    expect(await refusal(world, owner, withComputeBudget([other]))).toMatch(
      /expected balance-public/,
    );
  });

  it("refuses an extra instruction", async () => {
    const world = makeWorld();
    const owner = world.keypair.publicKey;
    const close = closeIx(owner, balanceAccount(world.env));
    const extra = SystemProgram.transfer({
      fromPubkey: owner,
      toPubkey: Keypair.generate().publicKey,
      lamports: 1,
    });
    expect(await refusal(world, owner, withComputeBudget([close, extra]))).toMatch(
      /expected balance-public/,
    );
  });

  it("refuses another fee payer", async () => {
    const world = makeWorld();
    const owner = world.keypair.publicKey;
    const close = closeIx(owner, balanceAccount(world.env));
    expect(await refusal(world, Keypair.generate().publicKey, withComputeBudget([close]))).toMatch(
      /not the fee payer/,
    );
  });
});
