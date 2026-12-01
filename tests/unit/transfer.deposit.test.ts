import { describe, expect, it } from "vitest";
import {
  DELEGATION_PROGRAM_ID,
  EPHEMERAL_SPL_TOKEN_PROGRAM_ID,
} from "@magicblock-labs/ephemeral-rollups-sdk";
import { Connection, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { WALLET_ASSERTION_PROGRAM } from "@/lib/rollup/signedCheck";
import { signatureOf } from "@/lib/transfer/send";
import { deposit as sponsoredDeposit, recoverDepositKey } from "@/lib/transfer/deposit";
import { dismissRollupSend } from "@/lib/transfer/dismiss";
import { programAddresses } from "@/lib/rollup/sdk";
import { keyDepositInstruction } from "@/lib/transfer/operation";
import type { SolanaRpc } from "@/lib/transfer/solanaRpc";
import { tryLockOwner } from "@/lib/transfer/lock";
import { withdraw } from "@/lib/transfer/withdraw";
import {
  RELAY_FEE,
  USDC,
  keyDeposit as deposit,
  legacyDeposit,
  makeWorld,
  type World,
} from "./transferWorld";

const ATOMS = 2_500_000n;
const AMOUNT = "2.5";

const isAssertion = (instruction: TransactionInstruction) =>
  instruction.programId.toBase58() === WALLET_ASSERTION_PROGRAM;

/** A wallet that signs the transaction with `count` assertion instructions appended, each carrying `bytes(message length of the transaction it was given)` bytes of data. */
function widenedByWallet(world: World, count: number, bytes = (_base: number) => 32) {
  world.env.signChecked = async (transaction) => {
    const data = Buffer.alloc(bytes(transaction.serializeMessage().length));
    const widened = new Transaction({
      feePayer: transaction.feePayer!,
      blockhash: transaction.recentBlockhash!,
      lastValidBlockHeight: transaction.lastValidBlockHeight!,
    }).add(
      ...transaction.instructions,
      ...Array.from(
        { length: count },
        () =>
          new TransactionInstruction({
            programId: new PublicKey(WALLET_ASSERTION_PROGRAM),
            keys: [{ pubkey: PublicKey.unique(), isSigner: false, isWritable: false }],
            data,
          }),
      ),
    );
    widened.partialSign(world.keypair);
    return widened;
  };
}

/** A gasless deposit whose two steps both land: the move into the owner's rollup balance and the owner's deposit into the seat. */
function sponsoredLanding(world: World) {
  world.solana.script({ fate: "land", effect: world.sponsoredDepositEffect(ATOMS) });
  world.rollup.script({ fate: "land", effect: world.ownerDepositEffect(ATOMS) });
}

/** A deposit whose three steps all land: the wallet's payment to the key, the key's move and the key's deposit into the seat. */
function landing(world: World) {
  world.stagedLanding(ATOMS);
  world.rollup.script({ fate: "land", effect: world.depositEffect(ATOMS) });
}

/** Writes down the single transaction an earlier version of the app sent, in which the wallet paid the key and the key moved the tokens into the rollup at once. */
async function earlierMove(world: World, signature = "sigA") {
  await world.env.journal.record(world.owner, {
    id: "old",
    kind: "deposit",
    atoms: ATOMS.toString(),
    step: "deposit",
    rollupBefore: "0",
    depositKey: world.depositKey.publicKey.toBase58(),
    sends: [
      {
        signature,
        lastValidBlockHeight: world.solana.height + 150,
        before: (100n * USDC).toString(),
        moved: ATOMS.toString(),
      },
    ],
  });
  world.events.length = 0;
}

describe("deposit preconditions", () => {
  it("accepts a real connection as the node", () => {
    const check = (connection: Connection): SolanaRpc => connection;
    expect(check).toBeTypeOf("function");
  });

  it("asks nothing about the seat and adds no minimum when the exchange sets none", async () => {
    const world = makeWorld();
    sponsoredLanding(world);
    const outcome = await sponsoredDeposit(world.env, { amount: AMOUNT });
    expect(outcome).toMatchObject({ status: "done" });
    expect(world.events).not.toContain("confirm-seat");
  });

  it("refuses less than the 0.5 USDC the fee service moves, before any signature", async () => {
    const world = makeWorld();
    const outcome = await sponsoredDeposit(world.env, { amount: "0.499999" });
    expect(outcome).toMatchObject({ status: "refused", reason: "below-minimum" });
    expect(world.events).toEqual([]);
    expect(world.payments.deposits).toBe(0);
  });

  it("refuses a first deposit below the minimum, confirming the seat first and before any signature", async () => {
    const world = makeWorld();
    world.exchange.minSeatDeposit = 10n * USDC;
    const outcome = await sponsoredDeposit(world.env, { amount: AMOUNT });
    expect(outcome).toMatchObject({
      status: "refused",
      reason: "below-seat-minimum",
      message: "Your first deposit opens your trading account: at least 10 USDC. Nothing was sent.",
    });
    expect(world.events).toEqual(["confirm-seat"]);
    expect(world.rows.size).toBe(0);
  });

  it("takes a deposit of exactly the minimum without asking about the seat", async () => {
    const world = makeWorld();
    world.exchange.minSeatDeposit = ATOMS;
    sponsoredLanding(world);
    const outcome = await sponsoredDeposit(world.env, { amount: AMOUNT });
    expect(outcome).toMatchObject({ status: "done", atoms: ATOMS });
    expect(world.events).not.toContain("confirm-seat");
  });

  it("takes a small deposit into an account the exchange confirms holds a seat", async () => {
    const world = makeWorld();
    world.exchange.minSeatDeposit = 10n * USDC;
    world.exchange.seated = true;
    sponsoredLanding(world);
    const outcome = await sponsoredDeposit(world.env, { amount: AMOUNT });
    expect(outcome).toMatchObject({ status: "done", atoms: ATOMS });
    expect(world.events[0]).toBe("confirm-seat");
  });

  it("does not move the wallet's funds when a swept seat leaves a small deposit below the minimum", async () => {
    const world = makeWorld();
    world.exchange.minSeatDeposit = 10n * USDC;
    world.exchange.seated = false;
    const outcome = await sponsoredDeposit(world.env, { amount: AMOUNT });
    expect(outcome).toMatchObject({ status: "refused", reason: "below-seat-minimum" });
    expect(world.events).not.toContain("sign");
    expect(world.events).not.toContain("journal:record");
  });

  it("needs no SOL at all", async () => {
    const world = makeWorld();
    world.solana.lamports = 0;
    sponsoredLanding(world);
    expect(await sponsoredDeposit(world.env, { amount: AMOUNT })).toMatchObject({ status: "done" });
  });

  it("refuses when the wallet holds less than the amount and the 0.2 USDC fee, before any signature", async () => {
    const world = makeWorld();
    world.fund({ onSolana: ATOMS + RELAY_FEE - 1n });
    const outcome = await sponsoredDeposit(world.env, { amount: AMOUNT });
    expect(outcome).toMatchObject({ status: "refused", reason: "insufficient-usdc" });
    expect(world.events).toEqual([]);
    expect(world.payments.deposits).toBe(0);
    expect(world.rows.size).toBe(0);
  });

  it("takes a deposit that leaves the wallet exactly the fee short of nothing", async () => {
    const world = makeWorld();
    world.fund({ onSolana: ATOMS + RELAY_FEE });
    sponsoredLanding(world);
    expect(await sponsoredDeposit(world.env, { amount: AMOUNT })).toMatchObject({ status: "done" });
    expect(world.solana.token(world.wallet)).toBe(0n);
  });

  it("refuses when the account is not open or the exchange is paused", async () => {
    const closed = makeWorld();
    closed.exchange.open = false;
    expect(await sponsoredDeposit(closed.env, { amount: AMOUNT })).toMatchObject({
      reason: "account-not-open",
    });
    const paused = makeWorld();
    paused.exchange.paused = true;
    expect(await sponsoredDeposit(paused.env, { amount: AMOUNT })).toMatchObject({
      reason: "exchange-paused",
    });
    expect([...closed.events, ...paused.events]).toEqual([]);
  });

  it("refuses an amount the token cannot hold without rounding it", async () => {
    const world = makeWorld();
    const outcome = await sponsoredDeposit(world.env, { amount: "0.0000001" });
    expect(outcome).toMatchObject({ status: "refused", reason: "invalid-amount" });
    expect(world.events).toEqual([]);
  });
});

describe("deposit steps", () => {
  it("moves the tokens into the seat and hands back to sync the view", async () => {
    const world = makeWorld();
    landing(world);
    const outcome = await deposit(world.env, { amount: AMOUNT });
    expect(outcome).toEqual({ status: "done", id: "id1", atoms: ATOMS, next: "syncView" });
    expect(world.solana.token(world.wallet)).toBe(100n * USDC - ATOMS);
    expect(world.rollup.token(world.keyAccount)).toBe(0n);
    expect(new Set(world.rollup.sent).size).toBe(1);
    expect(world.rows.size).toBe(0);
  });

  it("writes each send to the journal after it is signed and before it is broadcast", async () => {
    const world = makeWorld();
    landing(world);
    await deposit(world.env, { amount: AMOUNT });
    expect(world.events).toEqual([
      "sign",
      "journal:record",
      "broadcast:solana",
      "journal:record",
      "broadcast:solana",
      "journal:seat",
      "broadcast:rollup",
    ]);
  });

  it("gives the wallet a plain transaction with the owner as its only signer, and never the key's move", async () => {
    const world = makeWorld();
    landing(world);
    const seen: Transaction[] = [];
    const walletSign = world.env.signChecked;
    world.env.signChecked = async (transaction, shape, chain) => {
      seen.push(transaction);
      return walletSign(transaction, shape, chain);
    };
    await deposit(world.env, { amount: AMOUNT });
    expect(seen).toHaveLength(1);
    const message = seen[0].compileMessage();
    expect(message.header.numRequiredSignatures).toBe(1);
    expect(message.accountKeys[0].equals(world.keypair.publicKey)).toBe(true);
    const [fund, move] = world.solana.rawSent.map((raw) => Transaction.from(raw));
    expect(fund.verifySignatures()).toBe(true);
    expect(fund.signatures.filter((entry) => entry.signature !== null)).toHaveLength(1);
    expect(
      fund.instructions.some((entry) =>
        entry.keys.some((key) => key.pubkey.equals(DELEGATION_PROGRAM_ID)),
      ),
    ).toBe(false);
    expect(
      fund.instructions.some((entry) => entry.programId.equals(EPHEMERAL_SPL_TOKEN_PROGRAM_ID)),
    ).toBe(false);
    expect(
      move.instructions.some((entry) => entry.programId.equals(EPHEMERAL_SPL_TOKEN_PROGRAM_ID)),
    ).toBe(true);
  });

  it("has the deposit key alone pay for and sign its move", async () => {
    const world = makeWorld();
    landing(world);
    await deposit(world.env, { amount: AMOUNT });
    const move = Transaction.from(world.solana.rawSent[1]);
    const key = world.depositKey.publicKey;
    expect(move.feePayer?.equals(key)).toBe(true);
    expect(move.compileMessage().header.numRequiredSignatures).toBe(1);
    expect(move.signatures.map((entry) => entry.publicKey.toBase58())).toEqual([key.toBase58()]);
    expect(move.verifySignatures()).toBe(true);
    expect(world.signed).toHaveLength(1);
    expect(world.solana.sent[1]).toBe(signatureOf(world.solana.rawSent[1]));
  });

  it("journals the payment to the key as a fund send and the move as a move send, each before it is broadcast", async () => {
    const world = makeWorld();
    world.solana.script({ fate: "land", effect: world.fundEffect(ATOMS) });
    world.solana.script({ fate: "swallow" });
    await deposit(world.env, { amount: AMOUNT });
    const record = world.record()!;
    expect(record.sends.map((send) => send.leg)).toEqual(["fund", "move"]);
    expect(record.sends.map((send) => send.signature)).toEqual([...new Set(world.solana.sent)]);
    expect(record.depositKey).toBe(world.depositKey.publicKey.toBase58());
    expect(record.rollupBefore).toBe("0");
  });

  it("has the wallet sign the payment to the key with its assertions, and journals what is broadcast", async () => {
    const world = makeWorld();
    landing(world);
    widenedByWallet(world, 3);
    await deposit(world.env, { amount: AMOUNT });
    const [raw] = world.solana.rawSent;
    const sent = Transaction.from(raw);
    expect(sent.instructions.filter((entry) => isAssertion(entry))).toHaveLength(3);
    expect(sent.verifySignatures()).toBe(true);
    expect(sent.signatures.filter((entry) => entry.signature !== null)).toHaveLength(1);
    expect(world.solana.sent[0]).toBe(signatureOf(raw));
    expect(world.events.indexOf("journal:record")).toBeLessThan(
      world.events.indexOf("broadcast:solana"),
    );
  });

  it("refuses a wallet-widened transaction over 1,232 bytes before anything is broadcast", async () => {
    const world = makeWorld();
    landing(world);
    widenedByWallet(world, 1, (base) => 1300 - base);
    const outcome = await deposit(world.env, { amount: AMOUNT });
    expect(outcome).toMatchObject({ status: "refused", reason: "transaction-not-allowed" });
    expect((outcome as { message: string }).message).toMatch(/1232.*Nothing was sent/);
    expect(world.solana.rawSent).toEqual([]);
    expect(world.rows.size).toBe(0);
  });

  it("sends nothing when the wallet is refused", async () => {
    const world = makeWorld();
    world.env.signChecked = async () => {
      throw new Error("Refusing to sign: your wallet changed the transaction");
    };
    await expect(deposit(world.env, { amount: AMOUNT })).rejects.toThrow(/Refusing to sign/);
    expect(world.solana.rawSent).toEqual([]);
    expect(world.rows.size).toBe(0);
  });

  it("says why the first broadcast failed while it keeps waiting, without any address", async () => {
    const world = makeWorld();
    world.solana.sendRawTransaction = async () => {
      throw new Error("fetch failed for https://rollup.example/rpc?token=secret\nstack");
    };
    const outcome = await sponsoredDeposit(world.env, { amount: AMOUNT });
    expect(outcome).toMatchObject({ status: "waiting" });
    const message = (outcome as { message: string }).message;
    expect(message).toMatch(/The network answered the send with: fetch failed for/);
    expect(message).not.toMatch(/https?:|token=|secret/);
  });

  it("asks the wallet for one signature only, and a mainnet one", async () => {
    const world = makeWorld();
    landing(world);
    await deposit(world.env, { amount: AMOUNT });
    expect(world.signed).toHaveLength(1);
    const [transaction] = world.signed;
    const program = world.pins.programId;
    expect(transaction.instructions.some((ix) => ix.programId.equals(program))).toBe(false);
    expect(transaction.feePayer?.equals(world.keypair.publicKey)).toBe(true);
    const signers = transaction.signatures
      .filter((entry) => entry.signature !== null)
      .map((entry) => entry.publicKey.toBase58());
    expect(signers).toEqual([world.owner]);
  });

  it("has the deposit key sign and pay for the collateral deposit, crediting the owner", async () => {
    const world = makeWorld();
    landing(world);
    await deposit(world.env, { amount: AMOUNT });
    const [raw] = world.rollup.rawSent;
    const sent = Transaction.from(raw);
    expect(sent.feePayer?.equals(world.depositKey.publicKey)).toBe(true);
    expect(sent.signatures.map((entry) => entry.publicKey.toBase58())).toEqual([
      world.depositKey.publicKey.toBase58(),
    ]);
    expect(sent.instructions).toHaveLength(1);
    const expected = keyDepositInstruction(world.env, ATOMS);
    expect(sent.instructions[0].keys.map((key) => key.pubkey.toBase58())).toEqual(
      expected.keys.map((key) => key.pubkey.toBase58()),
    );
    expect(sent.instructions[0].keys.map((key) => key.pubkey.toBase58())).toContain(
      programAddresses(world.pins.programId).view(world.keypair.publicKey).toBase58(),
    );
    expect(world.record()).toBeUndefined();
  });

  it("writes the deposit key into the record with the move", async () => {
    const world = makeWorld();
    world.stagedLanding(ATOMS);
    world.rollup.script({ fate: "swallow" });
    await deposit(world.env, { amount: AMOUNT });
    expect(world.record()).toMatchObject({
      depositKey: world.depositKey.publicKey.toBase58(),
      rollupBefore: "0",
    });
    expect(world.record()?.seat).toMatchObject({ signer: "deposit-key" });
  });

  it("resumes from every state without asking the wallet again", async () => {
    const world = makeWorld();
    world.stagedLanding(ATOMS);
    world.rollup.script({ fate: "swallow" });
    await deposit(world.env, { amount: AMOUNT });
    world.rollup.statuses.set(world.rollup.sent[0], { err: null, confirmationStatus: "finalized" });
    world.events.length = 0;
    const resumed = await deposit(world.env, {
      amount: AMOUNT,
      intent: { kind: "resume", id: "id1", atoms: ATOMS.toString() },
    });
    expect(resumed).toMatchObject({ status: "done" });
    expect(world.events).not.toContain("sign");
  });

  it("refuses to begin a fresh move from a resume whose record is gone", async () => {
    const world = makeWorld();
    const outcome = await deposit(world.env, {
      amount: AMOUNT,
      intent: { kind: "resume", id: "gone", atoms: ATOMS.toString() },
    });
    expect(outcome).toMatchObject({ status: "refused" });
    expect(world.events).toEqual([]);
  });

  it("does not finish a record begun without a deposit key, and sends nothing", async () => {
    const world = makeWorld();
    await legacyDeposit(world, "fail", ATOMS);
    const outcome = await deposit(world.env, { amount: AMOUNT });
    expect(outcome).toMatchObject({ status: "refused", reason: "legacy-deposit" });
    expect(world.events).toEqual([]);
  });

  it("does not finish a record made with a different deposit key", async () => {
    const world = makeWorld();
    await earlierMove(world);
    await world.env.journal.finish(world.owner, "old");
    await world.env.journal.record(world.owner, {
      id: "old",
      kind: "deposit",
      atoms: ATOMS.toString(),
      step: "deposit",
      rollupBefore: "0",
      depositKey: PublicKey.unique().toBase58(),
      sends: [
        {
          signature: "sigB",
          lastValidBlockHeight: world.solana.height + 150,
          before: "0",
          moved: ATOMS.toString(),
        },
      ],
    });
    const outcome = await deposit(world.env, { amount: AMOUNT });
    expect(outcome).toMatchObject({ status: "refused", reason: "deposit-key-missing" });
    const message = (outcome as { message: string }).message;
    expect(message).toContain("transfer old");
    expect(message).toMatch(/Contact support/);
    expect(message).toMatch(/Do not deposit again/);
  });

  it("pays a later deposit into the same key, counting what it already held", async () => {
    const world = makeWorld();
    world.delegateKey(1_000_000n);
    landing(world);
    expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({ status: "done" });
    expect(world.rollup.token(world.keyAccount)).toBe(1_000_000n);
  });
  it("credits a balance left in the key when no transfer is open, journaled before it is sent", async () => {
    const world = makeWorld();
    world.delegateKey(ATOMS);
    world.rollup.script({ fate: "land", effect: world.depositEffect(ATOMS) });
    const outcome = await recoverDepositKey(world.env);
    expect(outcome).toMatchObject({ status: "done", atoms: ATOMS });
    expect(world.events).toEqual(["journal:record", "broadcast:rollup"]);
    expect(world.rollup.token(world.keyAccount)).toBe(0n);
    expect(world.rows.size).toBe(0);
  });

  it("carries an interrupted recovery on without sending it twice", async () => {
    const world = makeWorld();
    world.delegateKey(ATOMS);
    world.rollup.script({ fate: "swallow" });
    expect(await recoverDepositKey(world.env)).toMatchObject({ status: "waiting" });
    const [record] = [...world.rows.values()];
    world.rollup.statuses.set(world.rollup.sent[0], { err: null, confirmationStatus: "finalized" });
    const resumed = await deposit(world.env, {
      amount: "2.5",
      intent: { kind: "resume", id: record.id, atoms: record.atoms },
    });
    expect(resumed).toMatchObject({ status: "done" });
    expect(new Set(world.rollup.sent).size).toBe(1);
    expect(world.solana.sent).toEqual([]);
  });

  it("has nothing to do when the key holds nothing, and waits behind an open transfer", async () => {
    const world = makeWorld();
    world.delegateKey(0n);
    expect(await recoverDepositKey(world.env)).toMatchObject({
      status: "refused",
      reason: "nothing-to-recover",
    });
    await earlierMove(world);
    expect(await recoverDepositKey(world.env)).toMatchObject({
      status: "refused",
      reason: "unfinished-operation",
    });
    expect(world.rollup.sent).toEqual([]);
  });

  it("resumes after the move landed by sending only the deposit", async () => {
    const world = makeWorld();
    await earlierMove(world);
    world.solana.statuses.set("sigA", { err: null, confirmationStatus: "finalized" });
    world.delegateKey(ATOMS);
    world.solana.setToken(world.wallet, 100n * USDC - ATOMS);
    world.rollup.script({ fate: "land", effect: world.depositEffect(ATOMS) });
    const outcome = await deposit(world.env, { amount: AMOUNT });
    expect(outcome).toMatchObject({ status: "done", id: "old" });
    expect(world.solana.sent).toEqual([]);
    expect(world.rollup.sent).toHaveLength(1);
  });

  it("sends nothing while the move may still land", async () => {
    const world = makeWorld();
    await earlierMove(world);
    const outcome = await deposit(world.env, { amount: AMOUNT });
    expect(outcome).toMatchObject({ status: "waiting", id: "old" });
    expect(world.events).toEqual([]);
  });

  it("does not deposit again when the seat step is on record and its status shows success", async () => {
    const world = makeWorld();
    await earlierMove(world);
    world.solana.statuses.set("sigA", { err: null, confirmationStatus: "finalized" });
    world.delegateKey(0n);
    await world.env.journal.recordSeatSend(world.owner, "old", {
      state: "pending",
      at: "t",
      id: "s1",
      before: ATOMS.toString(),
      signature: "sigR",
      lastValidBlockHeight: world.rollup.height + 150,
    });
    world.rollup.statuses.set("sigR", { err: null, confirmationStatus: "finalized" });
    const outcome = await deposit(world.env, { amount: AMOUNT });
    expect(outcome).toMatchObject({ status: "done", id: "old" });
    expect(world.rollup.sent).toEqual([]);
    expect(world.rows.size).toBe(0);
  });

  it("reports a confirmed success as done but keeps the record until it is finalized", async () => {
    const world = makeWorld();
    world.stagedLanding(ATOMS);
    world.rollup.script({ fate: "swallow" });
    await deposit(world.env, { amount: AMOUNT });
    const signature = world.rollup.sent[0];
    world.rollup.statuses.set(signature, { err: null, confirmationStatus: "confirmed" });
    expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({ status: "done" });
    expect(world.rows.size).toBe(1);
    expect(await deposit(world.env, { amount: "1" })).toMatchObject({
      reason: "unfinished-operation",
    });
    world.rollup.statuses.set(signature, { err: null, confirmationStatus: "finalized" });
    world.solana.script({ fate: "swallow" });
    await deposit(world.env, { amount: "1" });
    expect(world.rows.has(`${world.owner}/id1`)).toBe(false);
    expect(new Set(world.rollup.sent).size).toBe(1);
  });

  it("records the rollup send's signature and expiry before it is broadcast", async () => {
    const world = makeWorld();
    world.stagedLanding(ATOMS);
    world.rollup.script({ fate: "swallow" });
    await deposit(world.env, { amount: AMOUNT });
    expect(world.record()?.seat).toMatchObject({
      state: "pending",
      signature: world.rollup.sent[0],
      lastValidBlockHeight: world.rollup.height + 150,
    });
  });

  it("never resends: pending waits, expired reports it did not go through, and only a dismissal by hand frees a new try", async () => {
    const world = makeWorld();
    world.stagedLanding(ATOMS);
    world.rollup.script({ fate: "swallow" });
    expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({ status: "waiting" });
    const seat = world.record()?.seat;
    for (const answer of [undefined, `lost:${seat?.id}`, `landed:${seat?.id}`]) {
      const outcome = await deposit(world.env, { amount: AMOUNT, answer });
      expect(outcome).toMatchObject({ status: "waiting" });
    }
    expect(await dismissRollupSend(world.env)).toMatchObject({ reason: "not-dismissable" });

    world.rollup.height += 200;
    for (let call = 0; call < 2; call += 1) {
      expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({
        status: "not-landed",
        signature: world.rollup.sent[0],
      });
    }
    expect(new Set(world.rollup.sent).size).toBe(1);

    expect(await dismissRollupSend(world.env)).toMatchObject({ status: "dismissed" });
    expect(new Set(world.rollup.sent).size).toBe(1);
    world.rollup.script({ fate: "land", effect: world.depositEffect(ATOMS) });
    expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({ status: "done" });
    expect(new Set(world.rollup.sent).size).toBe(2);
    expect(world.rollup.token(world.keyAccount)).toBe(0n);
  });

  it("does not take a balance change for proof that the deposit landed", async () => {
    const world = makeWorld();
    world.stagedLanding(ATOMS);
    world.rollup.script({ fate: "swallow" });
    await deposit(world.env, { amount: AMOUNT });
    world.depositEffect(ATOMS)();
    expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({ status: "waiting" });
    world.rollup.height += 200;
    expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({ status: "not-landed" });
    expect(world.record()).toBeDefined();
    expect(new Set(world.rollup.sent).size).toBe(1);
  });

  it("finds an original that landed late by its status", async () => {
    const world = makeWorld();
    world.stagedLanding(ATOMS);
    world.rollup.script({ fate: "swallow" });
    await deposit(world.env, { amount: AMOUNT });
    world.rollup.statuses.set(world.rollup.sent[0], { err: null, confirmationStatus: "finalized" });
    expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({ status: "done" });
    expect(new Set(world.rollup.sent).size).toBe(1);
    expect(world.rows.size).toBe(0);
  });

  it("keeps waiting on an error that is only confirmed, since it may still be rolled back", async () => {
    const world = makeWorld();
    world.stagedLanding(ATOMS);
    world.rollup.script({ fate: "swallow" });
    await deposit(world.env, { amount: AMOUNT });
    world.rollup.statuses.set(world.rollup.sent[0], {
      err: { InstructionError: [0, { Custom: 6150 }] },
      confirmationStatus: "confirmed",
    });
    world.rollup.height += 200;
    expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({ status: "waiting" });
    expect(world.record()?.seat?.state).toBe("pending");
    expect(new Set(world.rollup.sent).size).toBe(1);
  });

  it("clears an original whose status shows an error, strands the tokens, and sends nothing itself", async () => {
    const world = makeWorld();
    world.stagedLanding(ATOMS);
    world.rollup.script({ fate: "swallow" });
    await deposit(world.env, { amount: AMOUNT });
    world.rollup.statuses.set(world.rollup.sent[0], {
      err: { InstructionError: [0, { Custom: 6150 }] },
      confirmationStatus: "finalized",
    });
    expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({ status: "stranded" });
    expect(world.record()?.seat).toBeUndefined();
    expect(new Set(world.rollup.sent).size).toBe(1);
  });

  it.each([
    [6013, /New trading accounts are full right now\. Try again later\./],
    [6156, /first deposit was too small to open your trading account/],
  ])(
    "says why a final refusal %i of the seat step stranded the tokens, and that they are safe",
    async (code, reason) => {
      const world = makeWorld();
      world.stagedLanding(ATOMS);
      world.rollup.script({ fate: "swallow" });
      await deposit(world.env, { amount: AMOUNT });
      world.rollup.statuses.set(world.rollup.sent[0], {
        err: { InstructionError: [0, { Custom: code }] },
        confirmationStatus: "finalized",
      });
      const outcome = await deposit(world.env, { amount: AMOUNT });
      expect(outcome).toMatchObject({ status: "stranded" });
      const message = (outcome as { message: string }).message;
      expect(message).toMatch(reason);
      expect(message).toMatch(/safe/);
    },
  );

  it("treats a crash between the record and the send like any send: waits, reports, never rebuilds on its own", async () => {
    const world = makeWorld();
    await earlierMove(world);
    world.solana.statuses.set("sigA", { err: null, confirmationStatus: "finalized" });
    world.delegateKey(ATOMS);
    await world.env.journal.recordSeatSend(world.owner, "old", {
      state: "pending",
      at: "t",
      id: "s1",
      before: ATOMS.toString(),
      signature: "neverSent",
      lastValidBlockHeight: world.rollup.height + 150,
    });
    expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({ status: "waiting" });
    expect(world.rollup.sent).toEqual([]);
    world.rollup.height += 200;
    expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({ status: "not-landed" });
    expect(world.rollup.sent).toEqual([]);
  });

  it("sends nothing when a send cannot be placed, and only reads again when its status could not be read", async () => {
    const world = makeWorld();
    await earlierMove(world);
    world.solana.statuses.set("sigA", { err: null, confirmationStatus: "finalized" });
    world.delegateKey(ATOMS);
    await world.env.journal.recordSeatSend(world.owner, "old", {
      state: "pending",
      at: "t",
      id: "s1",
      before: ATOMS.toString(),
    });
    const legacy = await deposit(world.env, { amount: AMOUNT });
    expect(legacy).toMatchObject({ status: "unknown", subject: "rollup-send", answers: [] });

    const moved = makeWorld();
    await earlierMove(moved);
    moved.solana.statuses.set("sigA", { err: null, confirmationStatus: "finalized" });
    moved.delegateKey(ATOMS + 5n);
    await moved.env.journal.recordSeatSend(moved.owner, "old", {
      state: "pending",
      at: "t",
      id: "s1",
      before: ATOMS.toString(),
      signature: "sigR",
      lastValidBlockHeight: moved.rollup.height + 150,
    });
    moved.rollup.getSignatureStatus = async () => {
      throw new Error("endpoint down");
    };
    expect(await deposit(moved.env, { amount: AMOUNT })).toMatchObject({
      status: "waiting",
      message: expect.stringContaining("could not be read just now"),
    });
    moved.rollup.height += 200;
    expect(await dismissRollupSend(moved.env)).toMatchObject({ reason: "not-dismissable" });
    expect(moved.record()?.seat?.state).toBe("pending");
    expect([...world.rollup.sent, ...moved.rollup.sent]).toEqual([]);
  });

  it("refuses a different amount while an earlier deposit is unfinished", async () => {
    const world = makeWorld();
    await earlierMove(world);
    const outcome = await deposit(world.env, { amount: "1" });
    expect(outcome).toMatchObject({ status: "refused", reason: "unfinished-operation" });
    expect(world.events).toEqual([]);
  });

  it("strands the tokens in the rollup balance when the deposit is refused, and retries from there", async () => {
    const world = makeWorld();
    world.stagedLanding(ATOMS);
    world.rollup.script({ fate: "fail" });
    const stranded = await deposit(world.env, { amount: AMOUNT });
    expect(stranded).toMatchObject({ status: "stranded" });
    const strandedMessage = (stranded as { message: string }).message;
    expect(strandedMessage).toMatch(/safe/);
    expect(strandedMessage).toMatch(/do not need to send more/);
    expect(strandedMessage).not.toMatch(/Custom|InstructionError|deposit again by hand/);
    expect(world.rollup.token(world.keyAccount)).toBe(ATOMS);
    expect(world.rows.size).toBe(0);
    expect(world.solana.sent).toHaveLength(2);
  });

  it("does not block a withdrawal of the collateral already in the account while its tokens wait in the key", async () => {
    const world = makeWorld();
    world.stagedLanding(ATOMS);
    world.rollup.script({ fate: "fail" });
    expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({ status: "stranded" });
    world.delegate(0n);
    world.rollup.script({ fate: "land", effect: world.seatEffect(ATOMS) });
    world.solana.script({ fate: "land", effect: world.shuttleEffect(ATOMS) });
    const out = await withdraw(world.env, {
      amount: AMOUNT,
      freeCollateral: 5n * USDC,
      intent: { kind: "new" },
    });
    expect(out).toMatchObject({ status: "done" });
    expect(world.rollup.token(world.keyAccount)).toBe(ATOMS);
  });

  it("puts the tokens a refused deposit left in the key into the account once the program takes them", async () => {
    const world = makeWorld();
    world.stagedLanding(ATOMS);
    world.rollup.script({ fate: "fail" });
    expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({ status: "stranded" });
    world.rollup.script({ fate: "land", effect: world.depositEffect(ATOMS) });
    expect(await recoverDepositKey(world.env)).toMatchObject({ status: "done" });
    expect(world.rollup.token(world.keyAccount)).toBe(0n);
  });

  it("does not send a second payment or move when the first send's answer was lost", async () => {
    const world = makeWorld();
    world.solana.script(
      { fate: "land-lost", effect: world.fundEffect(ATOMS) },
      { fate: "land-lost", effect: world.moveEffect(ATOMS) },
    );
    world.rollup.script({ fate: "land", effect: world.depositEffect(ATOMS) });
    const outcome = await deposit(world.env, { amount: AMOUNT });
    expect(outcome).toMatchObject({ status: "done" });
    expect(world.solana.sent).toHaveLength(2);
  });

  it("is blocked while another tab holds the owner's lock", async () => {
    const world = makeWorld();
    sponsoredLanding(world);
    const other = await tryLockOwner(world.owner, world.locks);
    expect(other).not.toBeNull();
    expect(await sponsoredDeposit(world.env, { amount: AMOUNT })).toEqual({ status: "busy" });
    expect(world.events).toEqual([]);
    other?.release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await sponsoredDeposit(world.env, { amount: AMOUNT })).toMatchObject({
      status: "done",
    });
  });
});
