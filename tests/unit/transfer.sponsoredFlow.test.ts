import { describe, expect, it } from "vitest";
import {
  PublicKey,
  Transaction,
  TransactionInstruction,
  type Transaction as Tx,
} from "@solana/web3.js";
import {
  EPHEMERAL_SPL_TOKEN_PROGRAM_ID,
  deriveVault,
  deriveVaultAta,
} from "@magicblock-labs/ephemeral-rollups-sdk";
import nacl from "tweetnacl";
import { PROGRAM_ERROR, WIRE_ERROR_OFFSET } from "@/lib/rollup/refusals";
import type { TransferShape } from "@/lib/transfer/guard";
import { actionsOf, attentionOf } from "@/lib/transfer/attention";
import {
  depositInstruction,
  ownerBalanceDelegated,
  withdrawInstruction,
} from "@/lib/transfer/operation";
import { PaymentsError } from "@/lib/transfer/payments";
import { deposit, recoverDepositKey } from "@/lib/transfer/deposit";
import { finishCompleted, withdraw } from "@/lib/transfer/withdraw";
import { outcomeLine } from "@/lib/transfer/outcomeCopy";
import { signatureOf } from "@/lib/transfer/send";
import {
  RELAY_FEE,
  USDC,
  keyDeposit,
  makeWorld,
  type HistoryEntry,
  type World,
} from "./transferWorld";

const ATOMS = 2_500_000n;
const AMOUNT = "2.5";
const FREE = 5n * USDC;

const resume = (world: World) => {
  const record = world.record()!;
  return { kind: "resume", id: record.id, atoms: record.atoms } as const;
};

const depositLands = (world: World) => {
  world.solana.script({ fate: "land", effect: world.sponsoredDepositEffect(ATOMS) });
  world.rollup.script({ fate: "land", effect: world.ownerDepositEffect(ATOMS) });
};

describe("a gasless deposit", () => {
  it("moves the tokens through the fee service and the owner's own rollup balance into the seat", async () => {
    const world = makeWorld();
    depositLands(world);
    const outcome = await deposit(world.env, { amount: AMOUNT });
    expect(outcome).toMatchObject({ status: "done", atoms: ATOMS, next: "syncView" });
    expect(world.payments.deposits).toBe(1);
    expect(world.payments.lastDeposit).toMatchObject({ atoms: ATOMS });
    expect(world.solana.token(world.wallet)).toBe(100n * USDC - ATOMS - RELAY_FEE);
    expect(world.rollup.token(world.wallet)).toBe(0n);
    expect(world.rows.size).toBe(0);
  });

  it("asks for no SOL, journals the send under the sponsor's signature before broadcasting it, and the rollup step after", async () => {
    const world = makeWorld();
    world.solana.lamports = 0;
    depositLands(world);
    let recorded: unknown;
    const journal = world.env.journal;
    const record = journal.record.bind(journal);
    journal.record = async (owner, op) => {
      await record(owner, op);
      recorded = op;
    };
    await deposit(world.env, { amount: AMOUNT });
    expect(world.events).toEqual([
      "sign",
      "journal:record",
      "broadcast:solana",
      "sign",
      "journal:seat",
      "broadcast:rollup",
    ]);
    const [raw] = world.solana.rawSent;
    expect(world.solana.sent[0]).toBe(signatureOf(raw));
    const sent = Transaction.from(raw);
    expect(sent.feePayer?.equals(world.relay.sponsor)).toBe(true);
    expect(sent.verifySignatures()).toBe(true);
    expect(recorded).toMatchObject({
      kind: "deposit",
      sends: [{ signature: world.solana.sent[0], leg: "sponsored", moved: ATOMS.toString() }],
    });
    expect((recorded as { depositKey?: string }).depositKey).toBeUndefined();
  });

  it("never touches the deposit key", async () => {
    const world = makeWorld();
    depositLands(world);
    await deposit(world.env, { amount: AMOUNT });
    const keyed = world.solana.rawSent
      .map((raw) => Transaction.from(raw))
      .some((transaction) =>
        transaction.signatures.some((entry) => entry.publicKey.equals(world.depositKey.publicKey)),
      );
    expect(keyed).toBe(false);
  });

  it("builds nothing and sends nothing when the fee service cannot be reached", async () => {
    const world = makeWorld();
    world.payments.failWith = new PaymentsError("UNREACHABLE", "The fee service is not answering.");
    const outcome = await deposit(world.env, { amount: AMOUNT });
    expect(outcome).toMatchObject({ status: "refused", reason: "relay-unavailable" });
    expect(world.events).toEqual([]);
    expect(world.rows.size).toBe(0);
  });

  it("asks the wallet for nothing when the transaction is not the one this app would build", async () => {
    const world = makeWorld();
    world.payments.change = (instructions) => instructions.slice(0, -1);
    const outcome = await deposit(world.env, { amount: AMOUNT });
    expect(outcome).toMatchObject({ status: "refused", reason: "transaction-not-allowed" });
    expect(world.events).toEqual([]);
    expect(world.rows.size).toBe(0);
  });

  it("asks the wallet for nothing when the service's answer names another endpoint", async () => {
    const world = makeWorld();
    world.payments.alter = (built) => ({ ...built, sendTo: "ephemeral" });
    expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({
      status: "refused",
      reason: "transaction-not-allowed",
    });
    expect(world.events).toEqual([]);
  });

  it("sends nothing, and records nothing, when the wallet changes the transaction", async () => {
    const world = makeWorld();
    world.walletBehaviour.replace = (transaction: Tx) => {
      const widened = new Transaction({
        feePayer: transaction.feePayer!,
        blockhash: transaction.recentBlockhash!,
        lastValidBlockHeight: transaction.lastValidBlockHeight!,
      }).add(
        ...transaction.instructions,
        new TransactionInstruction({
          programId: new PublicKey("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95"),
          keys: [],
          data: Buffer.alloc(8),
        }),
      );
      widened.partialSign(world.keypair);
      return widened;
    };
    await expect(deposit(world.env, { amount: AMOUNT })).rejects.toThrow(
      /this wallet changed the transaction.*Try again or use another wallet/,
    );
    expect(world.solana.sent).toEqual([]);
    expect(world.rows.size).toBe(0);
  });

  it("sends nothing when the transaction the service built has already expired", async () => {
    const world = makeWorld();
    world.solana.expireAllBlockhashes();
    expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({
      status: "refused",
      reason: "send-failed",
    });
    expect(world.events).toEqual([]);
  });

  it("journals the blockhash and the shuttle, and a bound from our own node, not the service's early height", async () => {
    const world = makeWorld();
    world.payments.heightOffset = -140;
    world.solana.swallowAll();
    await deposit(world.env, { amount: AMOUNT });
    world.solana.clearPlans();
    const send = world.record()!.sends[0];
    const built = Transaction.from(world.solana.rawSent[0]);
    expect(send.blockhash).toBe(built.recentBlockhash);
    expect(send.shuttle).toBe(world.lastShuttle().toBase58());
    expect(world.payments.lastDeposit).toBeDefined();
    expect(send.lastValidBlockHeight).toBeGreaterThanOrEqual(world.solana.height + 150);
  });

  it("is not taken as unable to land when the service's height was early and the chain is past it", async () => {
    const world = makeWorld();
    world.payments.heightOffset = -140;
    world.solana.swallowAll();
    await deposit(world.env, { amount: AMOUNT });
    world.solana.clearPlans();
    world.solana.height += 20;
    const again = await deposit(world.env, { amount: AMOUNT, intent: resume(world) });
    expect(again).toMatchObject({ status: "waiting" });
    expect(world.payments.deposits).toBe(1);
    const sends = new Set(world.solana.sent).size;
    expect(sends).toBe(1);
  });

  it("is dropped, and a new one built, only once our own node says its blockhash expired and the chain is past our bound", async () => {
    const world = makeWorld();
    world.solana.swallowAll();
    await deposit(world.env, { amount: AMOUNT });
    world.solana.clearPlans();
    world.solana.height += 400;
    world.solana.expireAllBlockhashes();
    const outcome = await deposit(world.env, { amount: AMOUNT, intent: resume(world) });
    expect(outcome).toMatchObject({ status: "refused", reason: "send-failed" });
    expect(world.rows.size).toBe(0);
  });

  it("is not dropped when the chain is only a little past the bound, however sure the node is the blockhash expired", async () => {
    const world = makeWorld();
    world.solana.swallowAll();
    await deposit(world.env, { amount: AMOUNT });
    world.solana.clearPlans();
    world.solana.height += 200;
    world.solana.expireAllBlockhashes();
    const outcome = await deposit(world.env, { amount: AMOUNT, intent: resume(world) });
    expect(outcome).toMatchObject({ status: "waiting" });
    expect(world.payments.deposits).toBe(1);
    expect(world.rows.size).toBe(1);
  });

  it("keeps the record and builds nothing when the node's answers alternate between ahead and lagging backends", async () => {
    const answers = (flip: (call: number) => boolean) => {
      const world = makeWorld();
      return { world, flip };
    };
    const blockhashFlips = answers((call) => call % 2 === 0);
    const heightFlips = answers((call) => call % 2 === 0);
    for (const [kind, { world, flip }] of [
      ["blockhash", blockhashFlips],
      ["height", heightFlips],
    ] as const) {
      world.solana.swallowAll();
      await deposit(world.env, { amount: AMOUNT });
      world.solana.clearPlans();
      world.solana.height += 600;
      const ahead = world.solana.height;
      let calls = 0;
      if (kind === "blockhash") {
        world.solana.isBlockhashValid = async () => ({ value: flip((calls += 1)) });
      } else {
        world.solana.expireAllBlockhashes();
        world.solana.getBlockHeight = async (commitment?: string) =>
          commitment === "finalized" && flip((calls += 1)) ? ahead - 500 : ahead;
      }
      const outcome = await deposit(world.env, { amount: AMOUNT, intent: resume(world) });
      expect(outcome, kind).toMatchObject({ status: "waiting" });
      expect(world.payments.deposits, kind).toBe(1);
      expect(world.rows.size, kind).toBe(1);
    }
  });

  it("keeps the record when finalized heights go backwards between two looks", async () => {
    const world = makeWorld();
    world.solana.swallowAll();
    await deposit(world.env, { amount: AMOUNT });
    world.solana.clearPlans();
    world.solana.height += 600;
    world.solana.expireAllBlockhashes();
    const ahead = world.solana.height;
    let finalized = 0;
    world.solana.getBlockHeight = async (commitment?: string) =>
      commitment === "finalized" ? ahead - (finalized += 1) * 10 : ahead;
    const outcome = await deposit(world.env, { amount: AMOUNT, intent: resume(world) });
    expect(outcome).toMatchObject({ status: "waiting" });
    expect(world.payments.deposits).toBe(1);
  });

  it("is still waited for while the node says its blockhash is valid, however high the chain is", async () => {
    const world = makeWorld();
    world.solana.swallowAll();
    await deposit(world.env, { amount: AMOUNT });
    world.solana.clearPlans();
    world.solana.height += 400;
    const outcome = await deposit(world.env, { amount: AMOUNT, intent: resume(world) });
    expect(outcome).toMatchObject({ status: "waiting" });
    expect(world.rows.size).toBe(1);
  });

  it("sends nothing when the network would refuse it", async () => {
    const world = makeWorld();
    world.solana.simulateAnswers.push({ InstructionError: [0, { Custom: 1 }] });
    expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({
      status: "refused",
      reason: "simulation-failed",
    });
    expect(world.events).toEqual([]);
    expect(world.rows.size).toBe(0);
  });

  it("resumes after an interruption without asking the service or the wallet again, and never sends the move twice", async () => {
    const world = makeWorld();
    world.solana.swallowAll();
    const first = await deposit(world.env, { amount: AMOUNT });
    expect(first).toMatchObject({ status: "waiting" });
    world.solana.clearPlans();
    const sent = new Set(world.solana.sent).size;
    const signature = world.record()!.sends[0].signature;
    world.sponsoredDepositEffect(ATOMS)();
    world.solana.statuses.set(signature, { err: null, confirmationStatus: "finalized" });
    world.rollup.script({ fate: "land", effect: world.ownerDepositEffect(ATOMS) });
    const outcome = await deposit(world.env, { amount: AMOUNT, intent: resume(world) });
    expect(outcome).toMatchObject({ status: "done", atoms: ATOMS });
    expect(world.payments.deposits).toBe(1);
    expect(new Set(world.solana.sent).size).toBe(sent);
    expect(world.signed.filter((tx) => tx.feePayer?.equals(world.relay.sponsor))).toHaveLength(1);
    expect(world.rows.size).toBe(0);
  });

  it("does not build a second transaction while the first may still land", async () => {
    const world = makeWorld();
    world.solana.swallowAll();
    await deposit(world.env, { amount: AMOUNT });
    world.solana.clearPlans();
    const again = await deposit(world.env, { amount: AMOUNT });
    expect(again).toMatchObject({ status: "waiting" });
    expect(world.payments.deposits).toBe(1);
    expect(world.signed).toHaveLength(1);
  });

  it("calls a deposit whose move landed but whose balance the rollup does not show yet pending, and goes on once it shows", async () => {
    const world = makeWorld();
    world.solana.script({
      fate: "land",
      effect: world.sponsoredDepositEffect(ATOMS, { settled: false }),
    });
    const first = await deposit(world.env, { amount: AMOUNT });
    expect(first).toMatchObject({ status: "waiting" });
    expect((first as { message: string }).message).toMatch(/has not finished yet/);
    expect(world.rows.size).toBe(1);
    expect(world.rollup.sent).toEqual([]);
    world.settleDeposit(ATOMS);
    world.rollup.script({ fate: "land", effect: world.ownerDepositEffect(ATOMS) });
    const outcome = await deposit(world.env, { amount: AMOUNT, intent: resume(world) });
    expect(outcome).toMatchObject({ status: "done" });
    expect(world.payments.deposits).toBe(1);
    expect(world.solana.sent).toHaveLength(1);
  });

  it("does not credit the seat on an unrelated rise of the rollup balance while this deposit's shuttle is still open", async () => {
    const world = makeWorld();
    world.solana.script({
      fate: "land",
      effect: world.sponsoredDepositEffect(ATOMS, { settled: false }),
    });
    await deposit(world.env, { amount: AMOUNT });
    world.rollup.setToken(world.wallet, ATOMS);
    const again = await deposit(world.env, { amount: AMOUNT, intent: resume(world) });
    expect(again).toMatchObject({ status: "waiting" });
    expect(world.rollup.sent).toEqual([]);
    expect(world.signed).toHaveLength(1);
  });

  it("moves to a manual check when the balance arrived but the shuttle never closed, crediting nothing and offering the return", async () => {
    const world = makeWorld();
    world.solana.script({
      fate: "land",
      effect: world.sponsoredDepositEffect(ATOMS, { settled: false }),
    });
    await deposit(world.env, { amount: AMOUNT });
    world.rollup.setToken(world.wallet, ATOMS);
    const again = await deposit(world.env, { amount: AMOUNT, intent: resume(world) });
    expect(again).toMatchObject({ status: "waiting" });
    const text = (again as { message: string }).message;
    expect(text).toMatch(/needs a manual check/);
    expect(text).toMatch(/own balance in the rollup/);
    expect(text).toMatch(/Return it to your wallet/);
    expect(world.record()?.needsCheck).toBe("settlement-unverified");
    expect(world.rollup.sent).toEqual([]);
    const record = world.record()!;
    expect(actionsOf(attentionOf(record, null, [record]))).toContain("return");
  });

  it("clears the manual check and goes on once the shuttle does close", async () => {
    const world = makeWorld();
    world.solana.script({
      fate: "land",
      effect: world.sponsoredDepositEffect(ATOMS, { settled: false }),
    });
    await deposit(world.env, { amount: AMOUNT });
    world.rollup.setToken(world.wallet, ATOMS);
    await deposit(world.env, { amount: AMOUNT, intent: resume(world) });
    expect(world.record()?.needsCheck).toBe("settlement-unverified");
    world.solana.accounts.delete(world.lastShuttle().toBase58());
    world.rollup.script({ fate: "land", effect: world.ownerDepositEffect(ATOMS) });
    expect(await deposit(world.env, { amount: AMOUNT, intent: resume(world) })).toMatchObject({
      status: "done",
    });
    expect(world.rows.size).toBe(0);
  });

  it("does not credit the seat when the shuttle is closed but the balance has not risen", async () => {
    const world = makeWorld();
    world.solana.script({
      fate: "land",
      effect: world.sponsoredDepositEffect(ATOMS, { settled: false }),
    });
    await deposit(world.env, { amount: AMOUNT });
    world.solana.accounts.delete(world.lastShuttle().toBase58());
    const again = await deposit(world.env, { amount: AMOUNT, intent: resume(world) });
    expect(again).toMatchObject({ status: "waiting" });
    expect(world.rollup.sent).toEqual([]);
  });

  it("keeps the tokens in the owner's rollup balance when the seat deposit is refused, with a retry that charges no second fee", async () => {
    const world = makeWorld();
    world.solana.script({ fate: "land", effect: world.sponsoredDepositEffect(ATOMS) });
    world.rollup.script({ fate: "fail", code: 6150 });
    const stranded = await deposit(world.env, { amount: AMOUNT });
    expect(stranded).toMatchObject({ status: "stranded", recordKept: true });
    const text = outcomeLine("deposit", stranded, 6).text;
    expect(text).toContain("own balance in the rollup");
    expect(text).toContain("the fee is not charged again");
    expect(text).toContain("Try the deposit again");
    expect(world.rows.size).toBe(1);
    expect(world.rollup.token(world.wallet)).toBe(ATOMS);
    world.rollup.script({ fate: "land", effect: world.ownerDepositEffect(ATOMS) });
    const retried = await deposit(world.env, { amount: AMOUNT, intent: resume(world) });
    expect(retried).toMatchObject({ status: "done" });
    expect(world.payments.deposits).toBe(1);
    expect(world.solana.sent).toHaveLength(1);
    expect(world.rows.size).toBe(0);
  });

  it("says an upgrade is under way when the exchange refuses the step for that reason", async () => {
    const world = makeWorld();
    world.solana.script({ fate: "land", effect: world.sponsoredDepositEffect(ATOMS) });
    world.rollup.script({ fate: "fail", code: WIRE_ERROR_OFFSET + PROGRAM_ERROR.layoutNotActive });
    const outcome = await deposit(world.env, { amount: AMOUNT });
    expect(outcome).toMatchObject({ status: "refused", reason: "upgrade-under-way" });
    expect(world.rows.size).toBe(1);
  });

  it("is judged by the journal when the move's answer was lost, and never sent again", async () => {
    const world = makeWorld();
    world.solana.script({ fate: "land-lost", effect: world.sponsoredDepositEffect(ATOMS) });
    world.rollup.script({ fate: "land", effect: world.ownerDepositEffect(ATOMS) });
    const outcome = await deposit(world.env, { amount: AMOUNT });
    expect(outcome).toMatchObject({ status: "done" });
    expect(world.solana.sent).toHaveLength(1);
    expect(world.payments.deposits).toBe(1);
  });

  it("asks the wallet to sign twice, the second time on the rollup with no Solana fee", async () => {
    const world = makeWorld();
    depositLands(world);
    await deposit(world.env, { amount: AMOUNT });
    expect(world.signed).toHaveLength(2);
    const [solanaTx, rollupTx] = world.signed;
    expect(solanaTx.feePayer?.equals(world.relay.sponsor)).toBe(true);
    expect(rollupTx.feePayer?.equals(world.keypair.publicKey)).toBe(true);
    const signers = solanaTx.signatures.filter((entry) => entry.signature !== null);
    expect(signers.map((entry) => entry.publicKey.toBase58()).sort()).toEqual(
      [world.relay.sponsor.toBase58(), world.owner].sort(),
    );
    const ownerSignature = solanaTx.signatures.find((entry) =>
      entry.publicKey.equals(world.keypair.publicKey),
    )!.signature!;
    expect(
      nacl.sign.detached.verify(
        solanaTx.serializeMessage(),
        ownerSignature,
        world.keypair.publicKey.toBytes(),
      ),
    ).toBe(true);
  });
});

describe("a gasless withdrawal", () => {
  const ready = () => {
    const world = makeWorld();
    world.delegate(0n);
    world.fund({ onSolana: RELAY_FEE });
    world.rollup.script({ fate: "land", effect: world.seatEffect(ATOMS) });
    return world;
  };
  const ask = (world: World, intent?: Parameters<typeof withdraw>[1]["intent"]) =>
    withdraw(world.env, { amount: AMOUNT, freeCollateral: FREE, intent });

  it("asks the service for the exit with the fee paid from the wallet's USDC, and is done once the wallet is paid", async () => {
    const world = ready();
    world.solana.script({ fate: "land", effect: world.shuttleEffect(ATOMS) });
    expect(await ask(world)).toMatchObject({ status: "done", atoms: ATOMS });
    expect(world.payments.withdrawals).toBe(1);
    expect(world.payments.lastWithdraw).toMatchObject({ atoms: ATOMS });
    expect(world.solana.token(world.wallet)).toBe(ATOMS);
    expect(world.rows.size).toBe(0);
  });

  it("says it is on its way, and never sends again, while the wallet is not yet paid", async () => {
    const world = ready();
    world.solana.script({ fate: "land", effect: world.sponsoredWithdrawEffect(ATOMS) });
    const first = await ask(world);
    expect(first).toMatchObject({ status: "waiting" });
    const text = outcomeLine("withdraw", first, 6).text;
    expect(text).toMatch(/^The withdrawal was sent and is on its way to your wallet/);
    expect(text).not.toMatch(/Done/);
    expect(world.rows.size).toBe(1);
    expect(world.record()?.sends[0]).toMatchObject({ moved: ATOMS.toString(), leg: "sponsored" });
    const again = await ask(world, resume(world));
    expect(again).toMatchObject({ status: "waiting" });
    expect(world.payments.withdrawals).toBe(1);
    expect(world.solana.sent).toHaveLength(1);
    world.settleWithdrawal(ATOMS);
    const done = await ask(world, resume(world));
    expect(done).toMatchObject({ status: "done", atoms: ATOMS });
    expect(world.payments.withdrawals).toBe(1);
    expect(world.solana.sent).toHaveLength(1);
    expect(world.rows.size).toBe(0);
  });

  it("is not called paid because an unrelated credit makes the wallet balance look right", async () => {
    const world = ready();
    world.solana.script({ fate: "land", effect: world.sponsoredWithdrawEffect(ATOMS) });
    await ask(world);
    world.solana.setToken(world.wallet, world.solana.token(world.wallet) + ATOMS);
    const again = await ask(world, resume(world));
    expect(again).toMatchObject({ status: "waiting" });
    expect(outcomeLine("withdraw", again, 6).text).toMatch(
      /^The withdrawal was sent and is on its way/,
    );
    expect(world.rows.size).toBe(1);
    await finishCompleted(world.env);
    expect(world.rows.size).toBe(1);
  });

  it("says the payment is missing, marks the record and names the setup signature, when history read back to the setup holds none and the shuttle is finally closed, even if the balance looks right", async () => {
    const world = ready();
    world.solana.script({ fate: "land", effect: world.sponsoredWithdrawEffect(ATOMS) });
    await ask(world);
    world.settleWithdrawal(ATOMS, { payout: false });
    world.solana.setToken(world.wallet, world.solana.token(world.wallet) + ATOMS);
    const again = await ask(world, resume(world));
    expect(again).toMatchObject({ status: "waiting" });
    const text = outcomeLine("withdraw", again, 6).text;
    expect(text).toMatch(/missing or partial/);
    expect(text).toContain("2.5 USDC");
    expect(text).toContain(world.record()!.sends[0].signature);
    expect(world.record()?.needsCheck).toBe("payout-missing");
    expect(world.rows.size).toBe(1);
    expect(world.solana.sent).toHaveLength(1);
    await finishCompleted(world.env);
    expect(world.rows.size).toBe(1);
  });

  it("is only unconfirmed, and looked at again, while the shuttle's closure is not yet finalized", async () => {
    const world = ready();
    world.solana.script({ fate: "land", effect: world.sponsoredWithdrawEffect(ATOMS) });
    await ask(world);
    const shuttle = world.lastShuttle();
    world.settleWithdrawal(ATOMS, { payout: false });
    const read = world.solana.getAccountInfo.bind(world.solana);
    world.solana.getAccountInfo = async (address: PublicKey, commitment?: string) =>
      commitment === "finalized" && address.equals(shuttle)
        ? (world.solana.accounts.get("open") ?? ({ data: Buffer.alloc(1) } as never))
        : read(address);
    const again = await ask(world, resume(world));
    expect(outcomeLine("withdraw", again, 6).text).toMatch(/could not be confirmed yet/);
    expect(world.record()?.needsCheck).toBeUndefined();
  });

  it("is history incomplete, a manual check and never a missing payment, when a short page comes back before the setup is reached", async () => {
    const world = ready();
    world.solana.script({ fate: "land", effect: world.sponsoredWithdrawEffect(ATOMS) });
    await ask(world);
    const shuttle = world.lastShuttle();
    world.solana.accounts.delete(shuttle.toBase58());
    world.solana.history.delete(shuttle.toBase58());
    for (let at = 0; at < 3; at += 1) {
      world.solana.touch(shuttle, {
        signature: `noise${at}`,
        keys: [shuttle],
        programs: [],
        changes: [],
      });
    }
    const again = await ask(world, resume(world));
    const text = outcomeLine("withdraw", again, 6).text;
    expect(text).toMatch(/needs a manual check/);
    expect(text).not.toMatch(/missing or partial/);
    expect(world.record()?.needsCheck).toBe("payout-unscannable");
  });

  it("does not take another shuttle's payout, which only mentions this one read-only and debits the vault, for its own", async () => {
    const { world, text } = await afterClose((world, shuttle) => {
      const other = PublicKey.unique();
      const vault = deriveVaultAta(world.pins.mint, deriveVault(world.pins.mint)[0]);
      const entry = world.payoutTransaction(other, ATOMS);
      return [
        {
          ...entry,
          keys: [other, vault, world.wallet, shuttle],
          writable: [other, vault, world.wallet],
          instructions: [
            {
              program: EPHEMERAL_SPL_TOKEN_PROGRAM_ID,
              accounts: [other, vault, world.wallet, shuttle],
            },
          ],
          changes: [
            entry.changes[0],
            { ...entry.changes[1], account: vault, owner: PublicKey.unique().toBase58() },
          ],
        },
      ];
    });
    expect(text).toMatch(missing);
    expect(world.rows.size).toBe(1);
  });

  it("does not count a transaction in which this shuttle is writable and only the vault moves, without an instruction naming the shuttle", async () => {
    const { world, text } = await afterClose((world, shuttle) => {
      const vault = deriveVaultAta(world.pins.mint, deriveVault(world.pins.mint)[0]);
      const entry = world.payoutTransaction(shuttle, ATOMS);
      return [
        {
          ...entry,
          keys: [shuttle, vault, world.wallet],
          writable: [shuttle, vault, world.wallet],
          instructions: [
            { program: EPHEMERAL_SPL_TOKEN_PROGRAM_ID, accounts: [vault, world.wallet] },
          ],
          changes: [
            entry.changes[0],
            { ...entry.changes[1], account: vault, owner: PublicKey.unique().toBase58() },
          ],
        },
      ];
    });
    expect(text).toMatch(missing);
    expect(world.rows.size).toBe(1);
  });

  it("is called paid when this shuttle's own payment is found, even though the wallet spent the USDC meanwhile", async () => {
    const world = ready();
    world.solana.script({ fate: "land", effect: world.sponsoredWithdrawEffect(ATOMS) });
    await ask(world);
    world.settleWithdrawal(ATOMS);
    world.solana.setToken(world.wallet, 0n);
    const done = await ask(world, resume(world));
    expect(done).toMatchObject({ status: "done", atoms: ATOMS });
    expect(world.rows.size).toBe(0);
  });

  /** A withdrawal whose shuttle has closed with the history `history` gives it, and the text its next look says. */
  const afterClose = async (history: (world: World, shuttle: PublicKey) => HistoryEntry[]) => {
    const world = ready();
    world.solana.script({ fate: "land", effect: world.sponsoredWithdrawEffect(ATOMS) });
    await ask(world);
    const shuttle = world.lastShuttle();
    world.solana.accounts.delete(shuttle.toBase58());
    for (const entry of history(world, shuttle)) world.solana.touch(shuttle, entry);
    const again = await ask(world, resume(world));
    return { world, again, text: outcomeLine("withdraw", again, 6).text };
  };
  const unconfirmed = /missing or partial/;
  const missing = unconfirmed;

  it("ignores a payment of the wrong size or one that failed", async () => {
    const small = await afterClose((world, shuttle) => {
      const entry = world.payoutTransaction(shuttle, ATOMS - 1n);
      return [{ ...entry, signature: "small" }];
    });
    expect(small.again).toMatchObject({ status: "waiting" });
    expect(small.text).toMatch(unconfirmed);
    const failed = await afterClose((world, shuttle) => [
      { ...world.payoutTransaction(shuttle, ATOMS), err: { InstructionError: [0, "Custom"] } },
    ]);
    expect(failed.text).toMatch(unconfirmed);
  });

  it("ignores an unrelated transaction that only mentions the shuttle as a read-only account, however large its credit", async () => {
    const { world, text } = await afterClose((world, shuttle) => [
      {
        signature: "mention",
        keys: [shuttle, world.wallet],
        programs: [EPHEMERAL_SPL_TOKEN_PROGRAM_ID],
        changes: [
          {
            account: world.wallet,
            owner: world.owner,
            mint: world.pins.mint.toBase58(),
            before: 0n,
            after: ATOMS * 2n,
          },
        ],
      },
    ]);
    expect(text).toMatch(unconfirmed);
    expect(world.rows.size).toBe(1);
  });

  it("ignores a credit to another token account the wallet owns, even from the shuttle's own account", async () => {
    const { text, world } = await afterClose((world, shuttle) => {
      const entry = world.payoutTransaction(shuttle, ATOMS);
      const other = PublicKey.unique();
      return [
        {
          ...entry,
          keys: [shuttle, entry.keys[1], other],
          changes: [{ ...entry.changes[0], account: other }, entry.changes[1]],
        },
      ];
    });
    expect(text).toMatch(unconfirmed);
    expect(world.rows.size).toBe(1);
  });

  it("ignores a payment that no account of this shuttle or the vault funded, or that no program of the token program ran", async () => {
    const unfunded = await afterClose((world, shuttle) => {
      const entry = world.payoutTransaction(shuttle, ATOMS);
      return [
        {
          ...entry,
          changes: [entry.changes[0]],
          instructions: [{ program: EPHEMERAL_SPL_TOKEN_PROGRAM_ID, accounts: [world.wallet] }],
        },
      ];
    });
    expect(unfunded.text).toMatch(unconfirmed);
    const wrongProgram = await afterClose((world, shuttle) => [
      { ...world.payoutTransaction(shuttle, ATOMS), programs: [PublicKey.unique()] },
    ]);
    expect(wrongProgram.text).toMatch(unconfirmed);
  });

  it("accepts a payment from the vault's token account instead of the shuttle's", async () => {
    const world = ready();
    world.solana.script({ fate: "land", effect: world.sponsoredWithdrawEffect(ATOMS) });
    await ask(world);
    const shuttle = world.lastShuttle();
    world.solana.accounts.delete(shuttle.toBase58());
    const entry = world.payoutTransaction(shuttle, ATOMS);
    const vault = deriveVaultAta(world.pins.mint, deriveVault(world.pins.mint)[0]);
    world.solana.touch(shuttle, {
      ...entry,
      keys: [shuttle, vault, world.wallet],
      changes: [
        entry.changes[0],
        { ...entry.changes[1], account: vault, owner: PublicKey.unique().toBase58() },
      ],
    });
    expect(await ask(world, resume(world))).toMatchObject({ status: "done" });
  });

  it("finds the payment behind more than one page of unrelated transactions, and remembers it", async () => {
    const world = ready();
    world.solana.script({ fate: "land", effect: world.sponsoredWithdrawEffect(ATOMS) });
    await ask(world);
    const shuttle = world.lastShuttle();
    world.solana.accounts.delete(shuttle.toBase58());
    const setup = world.record()!.sends[0].signature;
    world.solana.touch(shuttle, { signature: setup, keys: [shuttle], programs: [], changes: [] });
    world.solana.touch(shuttle, world.payoutTransaction(shuttle, ATOMS));
    for (let at = 0; at < 150; at += 1) {
      world.solana.touch(shuttle, {
        signature: `noise${at}`,
        keys: [shuttle],
        programs: [],
        changes: [],
      });
    }
    expect(await ask(world, resume(world))).toMatchObject({ status: "done" });
    expect(world.solana.historyReads.pages).toBeGreaterThan(1);
  });

  it("writes the verified payout signature to the journal, and later looks go straight to it", async () => {
    const world = ready();
    world.solana.script({ fate: "land", effect: world.sponsoredWithdrawEffect(ATOMS) });
    await ask(world);
    const shuttle = world.lastShuttle();
    const unrelated = world.record();
    expect(unrelated?.sends[0].payout).toBeUndefined();
    world.solana.accounts.delete(shuttle.toBase58());
    const payout = world.payoutTransaction(shuttle, ATOMS);
    world.solana.touch(shuttle, payout);
    let recorded: string | undefined;
    const journal = world.env.journal;
    const markPayout = journal.markPayout.bind(journal);
    journal.markPayout = async (owner, id, signature, signed) => {
      recorded = signed;
      await markPayout(owner, id, signature, signed);
    };
    expect(await ask(world, resume(world))).toMatchObject({ status: "done" });
    expect(recorded).toBe(payout.signature);
  });

  it("goes straight to a recorded payout without scanning, even when the history is unreadable", async () => {
    const world = ready();
    world.solana.script({ fate: "land", effect: world.sponsoredWithdrawEffect(ATOMS) });
    await ask(world);
    const shuttle = world.lastShuttle();
    world.solana.accounts.delete(shuttle.toBase58());
    const payout = world.payoutTransaction(shuttle, ATOMS);
    world.solana.touch(shuttle, payout);
    const record = world.record()!;
    await world.env.journal.markPayout(
      world.owner,
      record.id,
      record.sends[0].signature,
      payout.signature,
    );
    world.solana.historyFails = true;
    const pages = world.solana.historyReads.pages;
    expect(await ask(world, resume(world))).toMatchObject({ status: "done" });
    expect(world.solana.historyReads.pages).toBe(pages);
  });

  it("says it needs a manual check, marks the record and closes nothing when the history cannot be read", async () => {
    const world = ready();
    world.solana.script({ fate: "land", effect: world.sponsoredWithdrawEffect(ATOMS) });
    await ask(world);
    world.solana.accounts.delete(world.lastShuttle().toBase58());
    world.solana.historyFails = true;
    const again = await ask(world, resume(world));
    expect(again).toMatchObject({ status: "waiting" });
    const text = outcomeLine("withdraw", again, 6).text;
    expect(text).toMatch(/needs a manual check/);
    expect(text).toContain(world.record()!.id);
    expect(world.record()?.needsCheck).toBe("payout-unscannable");
    await finishCompleted(world.env);
    expect(world.rows.size).toBe(1);
    expect(world.solana.sent).toHaveLength(1);
  });

  it("needs a manual check when more history follows the setup than one look reads", async () => {
    const world = ready();
    world.solana.script({ fate: "land", effect: world.sponsoredWithdrawEffect(ATOMS) });
    await ask(world);
    const shuttle = world.lastShuttle();
    world.solana.accounts.delete(shuttle.toBase58());
    for (let at = 0; at < 700; at += 1) {
      world.solana.touch(shuttle, {
        signature: `noise${at}`,
        keys: [shuttle],
        programs: [],
        changes: [],
      });
    }
    const again = await ask(world, resume(world));
    expect(outcomeLine("withdraw", again, 6).text).toMatch(/needs a manual check/);
    expect(world.record()?.needsCheck).toBe("payout-unscannable");
  });

  it("does not close the record in the background until the wallet has been paid", async () => {
    const world = ready();
    world.solana.script({ fate: "land", effect: world.sponsoredWithdrawEffect(ATOMS) });
    await ask(world);
    await finishCompleted(world.env);
    expect(world.rows.size).toBe(1);
    world.settleWithdrawal(ATOMS);
    await finishCompleted(world.env);
    expect(world.rows.size).toBe(0);
  });

  it("keeps the USDC in the rollup balance when the fee service is out, and exits only after it is back", async () => {
    const world = ready();
    world.payments.failWith = new PaymentsError("UNREACHABLE", "The fee service is not answering.");
    const outcome = await ask(world);
    expect(outcome).toMatchObject({
      status: "refused",
      reason: "relay-unavailable",
      inRollup: true,
    });
    expect(world.record()?.seat?.state).toBe("landed");
    expect(world.solana.sent).toEqual([]);
    world.payments.failWith = null;
    world.solana.script({ fate: "land", effect: world.shuttleEffect(ATOMS) });
    const retried = await ask(world, resume(world));
    expect(retried).toMatchObject({ status: "done" });
    expect(world.rollup.sent).toHaveLength(1);
  });

  it("refuses a transaction that is not the one this app would build before the wallet is asked", async () => {
    const world = ready();
    world.payments.impostor = world.keypair;
    const outcome = await ask(world);
    expect(outcome).toMatchObject({ status: "refused", reason: "transaction-not-allowed" });
    expect(world.solana.sent).toEqual([]);
  });

  it("needs no SOL when the owner's balance account is already delegated: the wallet's USDC covers the fee", async () => {
    const world = ready();
    world.solana.lamports = 0;
    world.solana.script({ fate: "land", effect: world.shuttleEffect(ATOMS) });
    expect(await ask(world)).toMatchObject({ status: "done" });
  });

  it("with no delegated balance account and an unsealed custody, needs SOL once to make it, and refuses before anything moves without it", async () => {
    const world = makeWorld();
    world.fund({ onSolana: RELAY_FEE });
    world.solana.lamports = 0;
    const outcome = await ask(world);
    expect(outcome).toMatchObject({ status: "refused", reason: "insufficient-sol" });
    expect(outcome.status === "refused" && outcome.message).toMatch(
      /making the wallet's balance account/,
    );
    expect(world.rollup.sent).toEqual([]);
    expect(world.solana.sent).toEqual([]);
    expect(world.rows.size).toBe(0);
  });

  it("with no delegated balance account and a sealed custody, cannot make one here and says so before anything moves", async () => {
    const world = makeWorld();
    world.env.sealed = true;
    world.fund({ onSolana: RELAY_FEE });
    world.rollup.script({ fate: "land", effect: world.seatEffect(ATOMS) });
    const outcome = await ask(world);
    expect(outcome).toMatchObject({ status: "refused", reason: "sealed-balance-missing" });
    expect(world.solana.sent).toEqual([]);
    expect(world.payments.withdrawals).toBe(0);
  });

  it("refuses an exit below the minimum even when the record is resumed", async () => {
    const world = ready();
    const outcome = await withdraw(world.env, { amount: "0.4", freeCollateral: FREE });
    expect(outcome).toMatchObject({ status: "refused", reason: "below-minimum" });
    expect(world.events).toEqual([]);
  });
});

describe("whether an exit needs SOL is read from the owner's balance account", () => {
  const delegated = (world: World) =>
    ownerBalanceDelegated(
      world.solana,
      world.keypair.publicKey,
      world.pins.mint,
      world.pins.validator,
    );

  it("is no SOL when the account is delegated to the pinned validator, and some when it is absent or delegated elsewhere", async () => {
    const present = makeWorld();
    present.delegate(0n);
    expect(await delegated(present)).toBe(true);
    expect(await delegated(makeWorld())).toBe(false);
    const elsewhere = makeWorld();
    elsewhere.delegate(0n, PublicKey.unique());
    expect(await delegated(elsewhere)).toBe(false);
  });
});

/**
 * A deployment that takes the owner's consent as a signed message: the wallet
 * signs nothing on the rollup, the seat's withdrawal is signed by an order key,
 * and the custody is sealed. The program's deposit takes its depositor's own
 * signature on any account however it was opened, so a new deposit still goes
 * the gasless way there, and the guard lets the wallet sign that one shape.
 */
describe("a deployment that takes the owner's consent as a signed message", () => {
  const messageWorld = () => {
    const world: World = makeWorld({
      withdrawByKey: async (atoms) => {
        world.seatEffect(atoms)();
        return { kind: "withdrawn" };
      },
    });
    world.env.sealed = true;
    return world;
  };

  it("takes the gasless route: the fee service moves the tokens and the owner signs the seat deposit", async () => {
    const world = messageWorld();
    depositLands(world);
    const outcome = await deposit(world.env, { amount: AMOUNT });
    expect(outcome).toMatchObject({ status: "done", atoms: ATOMS, next: "syncView" });
    expect(world.payments.deposits).toBe(1);
    expect(world.solana.sent).toHaveLength(1);
    expect(world.rollup.sent).toHaveLength(1);
    expect(world.signed).toHaveLength(2);
    expect(world.signed[0].feePayer?.equals(world.relay.sponsor)).toBe(true);
    expect(world.signed[1].feePayer?.equals(world.keypair.publicKey)).toBe(true);
    expect(world.record()).toBeUndefined();
  });

  it("asks for no SOL, and checks the relay fee as the gasless route does", async () => {
    const world = messageWorld();
    world.solana.lamports = 0;
    depositLands(world);
    expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({ status: "done" });
    const small = messageWorld();
    expect(await deposit(small.env, { amount: "0.1" })).toMatchObject({
      status: "refused",
      reason: "below-minimum",
    });
    expect(small.events).toEqual([]);
  });

  it("carries a sponsored record on to its seat deposit instead of stopping", async () => {
    const world = messageWorld();
    await world.env.journal.record(world.owner, {
      id: "g",
      kind: "deposit",
      atoms: ATOMS.toString(),
      step: "deposit",
      rollupBefore: "0",
      sends: [
        {
          signature: "sigG",
          lastValidBlockHeight: world.solana.height + 150,
          before: (100n * USDC).toString(),
          moved: ATOMS.toString(),
          leg: "sponsored",
          shuttle: PublicKey.unique().toBase58(),
        },
      ],
    });
    world.solana.statuses.set("sigG", { err: null, confirmationStatus: "finalized" });
    world.delegate(ATOMS);
    world.rollup.script({ fate: "land", effect: world.ownerDepositEffect(ATOMS) });
    const outcome = await deposit(world.env, {
      amount: AMOUNT,
      intent: { kind: "resume", id: "g", atoms: ATOMS.toString() },
    });
    expect(outcome).toMatchObject({ status: "done", atoms: ATOMS });
    expect(world.rollup.sent).toHaveLength(1);
  });

  it("still resumes a deposit-key record by the key route and asks nothing of the fee service", async () => {
    const world = messageWorld();
    world.stagedLanding(ATOMS);
    world.rollup.script({ fate: "land", effect: world.depositEffect(ATOMS) });
    const outcome = await keyDeposit(world.env, { amount: AMOUNT });
    expect(outcome).toMatchObject({ status: "done", atoms: ATOMS });
    expect(world.payments.deposits).toBe(0);
    expect(world.solana.sent).toHaveLength(2);
    expect(world.record()).toBeUndefined();
  });

  it("recovers what the deposit key holds in the rollup", async () => {
    const world = messageWorld();
    world.delegateKey(ATOMS);
    world.rollup.script({ fate: "land", effect: world.depositEffect(ATOMS) });
    expect(await recoverDepositKey(world.env)).toMatchObject({ status: "done", atoms: ATOMS });
    expect(world.rollup.token(world.keyAccount)).toBe(0n);
  });

  it("lets the wallet sign the pinned seat deposit and refuses every other wallet-signed rollup shape", async () => {
    const world = messageWorld();
    const owner = world.keypair.publicKey;
    const txOf = (instructions: TransactionInstruction[]) =>
      new Transaction({
        feePayer: owner,
        blockhash: PublicKey.default.toBase58(),
        lastValidBlockHeight: 1,
      }).add(...instructions);
    const signed = await world.env.signChecked(txOf([depositInstruction(world.env, ATOMS)]), {
      kind: "seat-deposit",
      atoms: ATOMS,
    });
    expect(signed.signatures.some((entry) => entry.signature !== null)).toBe(true);
    await expect(
      world.env.signChecked(txOf([depositInstruction(world.env, ATOMS + 1n)]), {
        kind: "seat-deposit",
        atoms: ATOMS,
      }),
    ).rejects.toThrow(/Refusing to sign/);
    const refused = /no wallet-signed rollup transaction other than the deposit/;
    const withdrawal = txOf([withdrawInstruction(world.env, ATOMS, [0])]);
    const shapes: TransferShape[] = [
      { kind: "seat-withdraw", atoms: ATOMS, marketIds: [0] },
      { kind: "setup" },
      { kind: "exit", atoms: ATOMS },
    ];
    for (const shape of shapes) {
      await expect(world.env.signChecked(withdrawal, shape)).rejects.toThrow(refused);
    }
  });

  it("still exits gaslessly: the seat is paid out by the order key and the wallet signs only the Solana transaction", async () => {
    const world = messageWorld();
    world.delegate(0n);
    world.fund({ onSolana: RELAY_FEE });
    world.solana.script({ fate: "land", effect: world.shuttleEffect(ATOMS) });
    const outcome = await withdraw(world.env, { amount: AMOUNT, freeCollateral: FREE });
    expect(outcome).toMatchObject({ status: "done", atoms: ATOMS });
    expect(world.payments.withdrawals).toBe(1);
    expect(world.signed).toHaveLength(1);
    expect(world.signed[0].feePayer?.equals(world.relay.sponsor)).toBe(true);
    expect(world.rollup.sent).toEqual([]);
  });
});
