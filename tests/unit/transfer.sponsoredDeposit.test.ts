import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { failureReasonOf } from "@/lib/failureReason";
import { SignedTransactionRefused } from "@/lib/rollup/ownerSend";
import { DEPOSIT_SPONSOR_UNSET } from "@/lib/rollup/pins";
import { WALLET_ASSERTION_PROGRAM } from "@/lib/rollup/signedCheck";
import { actionsOf, attentionOf } from "@/lib/transfer/attention";
import { MAX_COMPUTE_UNITS, SPONSORED_COMPUTE_UNITS } from "@/lib/transfer/computeBudget";
import { deposit, recoverDepositKey } from "@/lib/transfer/deposit";
import { fundSponsoredInstructions } from "@/lib/transfer/depositKey";
import {
  DepositSponsorError,
  createDepositSponsorApi,
  depositResultData,
} from "@/lib/transfer/depositSponsor";
import { track } from "@/lib/analytics";
import { signableRefusal, type TransferShape } from "@/lib/transfer/guard";
import { outcomeLine } from "@/lib/transfer/outcomeCopy";
import { PaymentsError } from "@/lib/transfer/payments";
import { returnToWallet } from "@/lib/transfer/returnToWallet";
import { minimumDepositAtoms, sponsoredCost } from "@/lib/transfer/sponsoredDeposit";
import { associatedTokenAddress, TOKEN_PROGRAM } from "@/lib/transfer/tokenAccounts";
import {
  RELAY_FEE,
  RENT_FEE,
  SPONSOR_FEE,
  USDC,
  beginOldGasless,
  makeWorld,
  type World,
} from "./transferWorld";
import { captureTracking, refusalRules } from "./trackedEvents";
import { lighthouse, phantomLike } from "./transferWallet";

const ATOMS = 2_500_000n;
const AMOUNT = "2.5";

const resume = (world: World) => {
  const record = world.record()!;
  return { kind: "resume", id: record.id, atoms: record.atoms } as const;
};

const sponsorKey = (world: World) => world.depositSponsorSigner.publicKey;

const depositError = (world: World) =>
  deposit(world.env, { amount: AMOUNT }).catch((caught: unknown) => caught);

afterEach(() => {
  vi.unstubAllGlobals();
});

const fundShape = (world: World, over: Partial<TransferShape> = {}): TransferShape =>
  ({
    kind: "sponsored-fund",
    atoms: ATOMS,
    relayFeeAtoms: RELAY_FEE,
    sponsorFeeAtoms: SPONSOR_FEE + RENT_FEE,
    createAccount: true,
    key: world.depositKey.publicKey,
    sponsor: sponsorKey(world),
    decimals: 6,
    units: 40_000,
    caps: { maxUnits: 50_000, maxMicroLamports: 50_000 },
    microLamports: 50_000,
    ...over,
  }) as TransferShape;

const fundInstructions = (
  world: World,
  over: Partial<Parameters<typeof fundSponsoredInstructions>[0]> = {},
) =>
  fundSponsoredInstructions({
    owner: world.keypair.publicKey,
    key: world.depositKey.publicKey,
    sponsor: sponsorKey(world),
    mint: world.pins.mint,
    decimals: 6,
    atoms: ATOMS,
    relayFeeAtoms: RELAY_FEE,
    sponsorFeeAtoms: SPONSOR_FEE + RENT_FEE,
    createAccount: true,
    ...over,
  });

const budget = (units = 40_000, price = 50_000) => [
  ComputeBudgetProgram.setComputeUnitLimit({ units }),
  ComputeBudgetProgram.setComputeUnitPrice({ microLamports: price }),
];

const txOf = (feePayer: PublicKey, instructions: TransactionInstruction[]) =>
  new Transaction({
    feePayer,
    blockhash: PublicKey.unique().toBase58(),
    lastValidBlockHeight: 100,
  }).add(...instructions);

const refusalOf = (world: World, transaction: Transaction, shape: TransferShape) =>
  signableRefusal(
    { pins: world.pins, owner: world.keypair.publicKey, token: world.token },
    transaction,
    shape,
  );

const key = (instruction: TransactionInstruction) =>
  instruction.keys.map((entry) => [entry.pubkey.toBase58(), entry.isSigner, entry.isWritable]);

describe("a sponsored deposit", () => {
  it("moves the tokens through the deposit key into the seat", async () => {
    const world = makeWorld();
    world.sponsoredDepositLands(ATOMS);
    const outcome = await deposit(world.env, { amount: AMOUNT });
    expect(outcome).toMatchObject({ status: "done", atoms: ATOMS, next: "syncView" });
    expect(world.solana.token(world.wallet)).toBe(
      100n * USDC - ATOMS - RELAY_FEE - SPONSOR_FEE - RENT_FEE,
    );
    expect(world.rollup.token(world.keyAccount)).toBe(0n);
    expect(world.rows.size).toBe(0);
    expect(world.depositSponsor.sponsorCalls).toBe(1);
    expect(world.payments.deposits).toBe(1);
    expect(world.payments.lastDeposit?.owner.equals(world.depositKey.publicKey)).toBe(true);
  });

  it("asks the wallet for exactly one transaction, a mainnet one nobody signed before it", async () => {
    const world = makeWorld();
    world.sponsoredDepositLands(ATOMS);
    await deposit(world.env, { amount: AMOUNT });
    expect(world.events.filter((event) => event === "sign")).toHaveLength(1);
    expect(world.chains).toEqual(["solana:mainnet"]);
    expect(world.unitCaps).toEqual([50_000]);
    expect(world.presigned).toEqual([0]);
    expect(world.signed).toHaveLength(1);
    expect(world.signed[0].feePayer?.equals(sponsorKey(world))).toBe(true);
    const sentToSolana = Transaction.from(world.solana.rawSent[0]);
    expect(sentToSolana.recentBlockhash).toBe(world.signed[0].recentBlockhash);
    const walletSigned = [...world.solana.rawSent, ...world.rollup.rawSent].filter((raw) =>
      Transaction.from(raw).signatures.some((entry) =>
        entry.publicKey.equals(world.keypair.publicKey),
      ),
    );
    expect(walletSigned).toHaveLength(1);
    expect(world.rollup.rawSent).toHaveLength(1);
  });

  it("signs the key's own steps with the key alone, and never routes the fee service's transaction to the wallet", async () => {
    const world = makeWorld();
    world.sponsoredDepositLands(ATOMS);
    await deposit(world.env, { amount: AMOUNT });
    const [, relayRaw] = world.solana.rawSent;
    const relay = Transaction.from(relayRaw);
    const signers = relay.signatures
      .filter((entry) => entry.signature !== null)
      .map((entry) => entry.publicKey.toBase58())
      .sort();
    expect(signers).toEqual(
      [world.relay.sponsor.toBase58(), world.depositKey.publicKey.toBase58()].sort(),
    );
    expect(relay.verifySignatures()).toBe(true);
    const seat = Transaction.from(world.rollup.rawSent[0]);
    expect(seat.feePayer?.equals(world.depositKey.publicKey)).toBe(true);
    expect(world.events.filter((event) => event === "sign")).toHaveLength(1);
  });

  it("journals every send before it is sent", async () => {
    const world = makeWorld();
    world.sponsoredDepositLands(ATOMS);
    await deposit(world.env, { amount: AMOUNT });
    expect(world.events).toEqual([
      "sign",
      "journal:record",
      "journal:record",
      "broadcast:solana",
      "journal:record",
      "broadcast:solana",
      "journal:seat",
      "broadcast:rollup",
    ]);
  });

  it("journals the fund send under the sponsor's signature, with the key and its rollup balance before", async () => {
    const world = makeWorld();
    world.solana.swallowAll();
    await deposit(world.env, { amount: AMOUNT });
    world.solana.clearPlans();
    const record = world.record()!;
    expect(record.depositKey).toBe(world.depositKey.publicKey.toBase58());
    expect(record.rollupBefore).toBe("0");
    const [send] = record.sends;
    expect(send).toMatchObject({ leg: "sponsor-fund", moved: ATOMS.toString() });
    const sent = Transaction.from(world.solana.rawSent[0]);
    expect(send.signature).toBe(world.solana.sent[0]);
    expect(sent.signatures[0].publicKey.equals(sponsorKey(world))).toBe(true);
    expect(sent.verifySignatures()).toBe(true);
  });

  it("completes with a wallet that appends assertion instructions and raises the compute limit, as Phantom does", async () => {
    const world = makeWorld();
    world.walletBehaviour.replace = phantomLike(world, { units: 45_000 });
    world.sponsoredDepositLands(ATOMS);
    const outcome = await deposit(world.env, { amount: AMOUNT });
    expect(outcome).toMatchObject({ status: "done" });
    const posted = world.depositSponsor.posted[0];
    expect(
      posted.instructions.some((instruction) =>
        instruction.programId.equals(new PublicKey(WALLET_ASSERTION_PROGRAM)),
      ),
    ).toBe(true);
    const sent = Transaction.from(world.solana.rawSent[0]);
    expect(sent.instructions).toHaveLength(6);
    expect(sent.verifySignatures()).toBe(true);
  });

  it("completes when a wallet appends two assertions and raises the limit to 300,000, once the service allows 1,400,000", async () => {
    const world = makeWorld();
    world.depositSponsor.maxComputeUnits = 1_400_000;
    world.walletBehaviour.replace = phantomLike(world, { units: 300_000, assertions: 2 });
    world.sponsoredDepositLands(ATOMS);
    expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({ status: "done" });
    expect(world.unitCaps).toEqual([1_400_000]);
  });

  it("refuses the same wallet change when the service allows only 100,000, and the failure reads as a changed transaction", async () => {
    const world = makeWorld();
    world.depositSponsor.maxComputeUnits = 100_000;
    world.walletBehaviour.replace = phantomLike(world, { units: 300_000, assertions: 2 });
    const tracking = captureTracking();
    const error = await depositError(world);
    expect(error).toBeInstanceOf(SignedTransactionRefused);
    expect(refusalRules(tracking)).toEqual(["limit_over_cap"]);
    expect(failureReasonOf(error)).toBe("wallet_changed_tx");
    expect(failureReasonOf(new Error("deposit failed", { cause: error }))).toBe(
      "wallet_changed_tx",
    );
    expect(world.solana.sent).toEqual([]);
  });

  it("accepts a wallet that lowers the compute limit from 40,000 to 31,000, and refuses a limit of 0", async () => {
    const lowered = makeWorld();
    lowered.walletBehaviour.replace = phantomLike(lowered, { units: 31_000 });
    lowered.sponsoredDepositLands(ATOMS);
    expect(await deposit(lowered.env, { amount: AMOUNT })).toMatchObject({ status: "done" });

    const zero = makeWorld();
    zero.walletBehaviour.replace = phantomLike(zero, { units: 0 });
    const tracking = captureTracking();
    expect(await depositError(zero)).toBeInstanceOf(SignedTransactionRefused);
    expect(refusalRules(tracking)).toEqual(["instruction_changed"]);
    expect(zero.solana.sent).toEqual([]);
  });

  it("refuses an assertion that names the sponsor, and accepts one that names the owner or the deposit key", async () => {
    const refused = makeWorld();
    refused.walletBehaviour.replace = phantomLike(refused, {
      units: 45_000,
      names: sponsorKey(refused),
    });
    const tracking = captureTracking();
    const error = await depositError(refused);
    expect(error).toBeInstanceOf(SignedTransactionRefused);
    expect(refusalRules(tracking)).toEqual(["assertion_names_fee_payer"]);
    expect((error as SignedTransactionRefused).reason).toContain("names the fee sponsor's account");
    expect(refused.solana.sent).toEqual([]);

    for (const name of ["owner", "key"] as const) {
      const world = makeWorld();
      const names = name === "owner" ? world.keypair.publicKey : world.depositKey.publicKey;
      world.walletBehaviour.replace = phantomLike(world, { units: 45_000, names });
      world.sponsoredDepositLands(ATOMS);
      expect(await deposit(world.env, { amount: AMOUNT }), name).toMatchObject({ status: "done" });
    }
  });

  it("accepts a raised limit within the service's terms with no assertion instruction", async () => {
    const world = makeWorld();
    world.walletBehaviour.replace = phantomLike(world, { units: 45_000, assertions: 0 });
    world.sponsoredDepositLands(ATOMS);
    expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({ status: "done" });
  });

  describe("when the wallet sets the compute unit price", () => {
    const priced = (price: number) => {
      const world = makeWorld();
      world.depositSponsor.maxMicroLamportsPerCu = 80_000;
      world.walletBehaviour.replace = phantomLike(world, { units: 45_000, price });
      return world;
    };

    it("accepts a price raised to the service's cap, and a lowered one", async () => {
      for (const price of [80_000, 10_000]) {
        const world = priced(price);
        world.sponsoredDepositLands(ATOMS);
        expect(await deposit(world.env, { amount: AMOUNT }), String(price)).toMatchObject({
          status: "done",
        });
        expect(world.priceCaps).toEqual([80_000]);
      }
    });

    it("refuses a price one above the cap as price_over_cap", async () => {
      const world = priced(80_001);
      const tracking = captureTracking();
      const error = await depositError(world);
      expect(error).toBeInstanceOf(SignedTransactionRefused);
      expect(refusalRules(tracking)).toEqual(["price_over_cap"]);
      expect(failureReasonOf(error)).toBe("wallet_changed_tx");
      expect(world.solana.sent).toEqual([]);
    });
  });

  it("refuses a wallet that raises the compute limit past what the sponsor allows", async () => {
    const world = makeWorld();
    world.walletBehaviour.replace = phantomLike(world, { units: 60_000 });
    await expect(deposit(world.env, { amount: AMOUNT })).rejects.toThrow(/changed the transaction/);
    expect(world.solana.sent).toEqual([]);
    expect(world.rows.size).toBe(0);
  });

  it("asks nothing of the wallet when the deposit service cannot be reached or refuses", async () => {
    const down = makeWorld();
    down.depositSponsor.failWith = new DepositSponsorError(
      "UNAVAILABLE",
      "Deposits are paused for a moment. Try again later. Nothing was sent.",
    );
    expect(await deposit(down.env, { amount: AMOUNT })).toMatchObject({
      status: "refused",
      reason: "sponsor-unavailable",
    });
    expect(down.events).toEqual([]);
    expect(down.rows.size).toBe(0);
  });

  it("shows the service's refusal after the wallet signed, and leaves no open deposit behind", async () => {
    for (const code of ["REFUSED", "RATE_LIMITED", "PAUSED"] as const) {
      const world = makeWorld();
      const reason = `The deposit service refused it: Solana would refuse this transaction (${code}). Nothing was sent.`;
      world.depositSponsor.sponsor = async () => {
        throw new DepositSponsorError(code, reason);
      };
      const outcome = await deposit(world.env, { amount: AMOUNT });
      expect(outcome, code).toEqual({
        status: "refused",
        reason: "sponsor-unavailable",
        message: reason,
      });
      expect(outcomeLine("deposit", outcome, 6), code).toEqual({ tone: "error", text: reason });
      expect(world.solana.sent, code).toEqual([]);
      expect(world.record(), code).toBeUndefined();
      expect(world.events.slice(0, 2), code).toEqual(["sign", "journal:record"]);
    }
  });

  it("keeps checking a payment the service may have signed when no answer came back", async () => {
    const world = makeWorld();
    world.depositSponsor.sponsor = async () => {
      throw new DepositSponsorError(
        "UNREACHABLE",
        "The deposit service is not answering right now.",
      );
    };
    const outcome = await deposit(world.env, { amount: AMOUNT });
    expect(outcome).toMatchObject({ status: "waiting" });
    expect(outcomeLine("deposit", outcome, 6)).toEqual({
      tone: "warn",
      text: "The deposit service is not answering right now. The payment may still go through, so do not deposit again: it is checked again when you come back, and nothing is sent twice.",
    });
    expect(world.solana.sent).toEqual([]);
    expect(world.record()?.pendingFund).toBeDefined();
  });

  it("fails closed while the build pins no real sponsor: nothing is asked of the service or the wallet", async () => {
    const world = makeWorld();
    world.env.sponsorPin = {
      sponsor: new PublicKey(DEPOSIT_SPONSOR_UNSET),
      maxFeeAtoms: SPONSOR_FEE,
      maxRentFeeAtoms: RENT_FEE,
    };
    const outcome = await deposit(world.env, { amount: AMOUNT });
    expect(outcome).toMatchObject({ status: "refused", reason: "sponsor-unavailable" });
    expect((outcome as { message: string }).message).toMatch(/not switched on yet/);
    expect(world.depositSponsor.termsCalls).toBe(0);
    expect(world.events).toEqual([]);
    expect(world.rows.size).toBe(0);
  });

  it("refuses a service that names another sponsor or asks more than the pinned fee", async () => {
    const other = makeWorld();
    other.depositSponsor.namedSponsor = Keypair.generate().publicKey;
    expect(await deposit(other.env, { amount: AMOUNT })).toMatchObject({
      status: "refused",
      reason: "sponsor-unavailable",
    });
    expect(other.events).toEqual([]);

    const dear = makeWorld();
    dear.depositSponsor.feeAtoms = SPONSOR_FEE + 1n;
    expect(await deposit(dear.env, { amount: AMOUNT })).toMatchObject({
      status: "refused",
      reason: "sponsor-unavailable",
    });
    expect(dear.events).toEqual([]);

    const generous = makeWorld();
    generous.depositSponsor.maxComputeUnits = MAX_COMPUTE_UNITS + 1;
    expect(await deposit(generous.env, { amount: AMOUNT })).toMatchObject({
      status: "refused",
      reason: "sponsor-unavailable",
    });
    expect(generous.events).toEqual([]);

    const atCeiling = makeWorld();
    atCeiling.depositSponsor.maxComputeUnits = MAX_COMPUTE_UNITS;
    atCeiling.sponsoredDepositLands(ATOMS);
    expect(await deposit(atCeiling.env, { amount: AMOUNT })).toMatchObject({ status: "done" });
    expect(atCeiling.unitCaps).toEqual([1_400_000]);

    const tight = makeWorld();
    tight.depositSponsor.maxComputeUnits = 20_000;
    tight.sponsoredDepositLands(ATOMS);
    expect(await deposit(tight.env, { amount: AMOUNT })).toMatchObject({ status: "done" });
    expect(tight.unitCaps).toEqual([20_000]);
  });

  it("refuses a wallet that cannot cover the amount and both fees, and an amount below the least", async () => {
    const poor = makeWorld();
    poor.fund({ onSolana: ATOMS + RELAY_FEE });
    expect(await deposit(poor.env, { amount: AMOUNT })).toMatchObject({
      status: "refused",
      reason: "insufficient-usdc",
    });
    expect(poor.events).toEqual([]);

    const small = makeWorld();
    const outcome = await deposit(small.env, { amount: "0.7" });
    expect(outcome).toMatchObject({ status: "refused", reason: "below-minimum" });
    expect(small.events).toEqual([]);
  });

  it("sends nothing when the network would refuse the transaction", async () => {
    const world = makeWorld();
    world.solana.simulateAnswers.push({ InstructionError: [0, { Custom: 1 }] });
    expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({
      status: "refused",
      reason: "simulation-failed",
    });
    expect(world.events).toEqual([]);
    expect(world.depositSponsor.sponsorCalls).toBe(0);
  });
});

describe("the transaction the deposit service returns", () => {
  const ownerSignatureOf = (world: World, transaction: Transaction) =>
    transaction.signatures.find((entry) => entry.publicKey.equals(world.keypair.publicKey))!;

  it("is sent only when its message is the one the wallet signed, with both signatures valid", async () => {
    const world = makeWorld();
    world.sponsoredDepositLands(ATOMS);
    await deposit(world.env, { amount: AMOUNT });
    const sent = Transaction.from(world.solana.rawSent[0]);
    const posted = world.depositSponsor.posted[0];
    expect(sent.serializeMessage().equals(posted.serializeMessage())).toBe(true);
    expect(sent.verifySignatures()).toBe(true);
    expect(ownerSignatureOf(world, sent).signature).not.toBeNull();
  });

  it("is refused, and nothing is sent or recorded, when its message differs", async () => {
    const world = makeWorld();
    world.depositSponsor.tamper = (answer) => {
      const owner = ownerSignatureOf(world, answer);
      const changed = new Transaction({
        feePayer: answer.feePayer!,
        blockhash: answer.recentBlockhash!,
        lastValidBlockHeight: answer.lastValidBlockHeight!,
      }).add(...answer.instructions.slice(0, -1));
      changed.addSignature(owner.publicKey, owner.signature!);
      changed.partialSign(world.depositSponsorSigner);
      return changed;
    };
    const outcome = await deposit(world.env, { amount: AMOUNT });
    expect(outcome).toMatchObject({ status: "waiting" });
    expect((outcome as { message: string }).message).toMatch(/not the payment you approved/);
    expect(world.solana.sent).toEqual([]);
    expect(world.record()?.pendingFund).toBeDefined();
  });

  it("is refused when the owner's signature was removed or changed", async () => {
    for (const change of ["removed", "changed"] as const) {
      const world = makeWorld();
      world.depositSponsor.tamper = (answer) => {
        const owner = ownerSignatureOf(world, answer);
        owner.signature = change === "removed" ? null : Buffer.alloc(64, 7);
        return answer;
      };
      const outcome = await deposit(world.env, { amount: AMOUNT });
      expect(outcome, change).toMatchObject({ status: "waiting" });
      expect(world.solana.sent, change).toEqual([]);
      expect(world.record()?.pendingFund, change).toBeDefined();
    }
  });

  it("is refused when the sponsor's signature is missing or forged", async () => {
    for (const change of ["missing", "forged"] as const) {
      const world = makeWorld();
      world.depositSponsor.tamper = (answer) => {
        const sponsor = answer.signatures.find((entry) =>
          entry.publicKey.equals(sponsorKey(world)),
        )!;
        if (change === "missing") sponsor.signature = null;
        if (change === "forged") sponsor.signature = Buffer.alloc(64, 9);
        return answer;
      };
      const outcome = await deposit(world.env, { amount: AMOUNT });
      expect(outcome, change).toMatchObject({ status: "waiting" });
      expect(world.solana.sent, change).toEqual([]);
      expect(world.record()?.pendingFund, change).toBeDefined();
    }
  });

  it("is refused when it cannot be read", async () => {
    const world = makeWorld();
    world.depositSponsor.sponsor = async () => "not a transaction";
    expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({ status: "waiting" });
    expect(world.solana.sent).toEqual([]);
    expect(world.record()?.pendingFund).toBeDefined();
  });
});

describe("the wallet's transaction", () => {
  const wallet = (world: World) => world.keypair.publicKey;

  it("has the exact shape the deposit service validates, byte for byte", async () => {
    const world = makeWorld();
    world.sponsoredDepositLands(ATOMS);
    await deposit(world.env, { amount: AMOUNT });
    const sent = Transaction.from(world.solana.rawSent[0]);
    const sponsor = sponsorKey(world);
    const keyAccount = associatedTokenAddress(world.depositKey.publicKey, world.pins.mint);
    const owner = wallet(world);
    const ownerAccount = associatedTokenAddress(owner, world.pins.mint);
    const sponsorAccount = associatedTokenAddress(sponsor, world.pins.mint);
    const transfer = (to: PublicKey, atoms: bigint) => {
      const data = Buffer.alloc(10);
      data[0] = 12;
      data.writeBigUInt64LE(atoms, 1);
      data[9] = 6;
      return {
        programId: TOKEN_PROGRAM.toBase58(),
        keys: [
          [ownerAccount.toBase58(), false, true],
          [world.pins.mint.toBase58(), false, false],
          [to.toBase58(), false, true],
          [owner.toBase58(), true, false],
        ],
        data: data.toString("hex"),
      };
    };
    const shapeOf = (instruction: TransactionInstruction) => ({
      programId: instruction.programId.toBase58(),
      keys: key(instruction),
      data: Buffer.from(instruction.data).toString("hex"),
    });
    const limit = Buffer.alloc(5);
    limit[0] = 2;
    limit.writeUInt32LE(40_000, 1);
    const price = Buffer.alloc(9);
    price[0] = 3;
    price.writeBigUInt64LE(50_000n, 1);
    expect(sent.feePayer?.equals(sponsor)).toBe(true);
    expect(sent.instructions.map(shapeOf)).toEqual([
      {
        programId: ComputeBudgetProgram.programId.toBase58(),
        keys: [],
        data: limit.toString("hex"),
      },
      {
        programId: ComputeBudgetProgram.programId.toBase58(),
        keys: [],
        data: price.toString("hex"),
      },
      {
        programId: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
        keys: [
          [sponsor.toBase58(), true, true],
          [keyAccount.toBase58(), false, true],
          [world.depositKey.publicKey.toBase58(), true, false],
          [world.pins.mint.toBase58(), false, false],
          ["11111111111111111111111111111111", false, false],
          [TOKEN_PROGRAM.toBase58(), false, false],
        ],
        data: "01",
      },
      transfer(keyAccount, ATOMS + RELAY_FEE),
      transfer(sponsorAccount, SPONSOR_FEE + RENT_FEE),
    ]);
    const signers = sent.signatures.map((entry) => entry.publicKey.toBase58());
    expect(signers[0]).toBe(sponsor.toBase58());
    expect([...signers].sort()).toEqual(
      [sponsor.toBase58(), owner.toBase58(), world.depositKey.publicKey.toBase58()].sort(),
    );
    expect(sent.signatures.every((entry) => entry.signature !== null)).toBe(true);
    expect(sent.verifySignatures()).toBe(true);
  });

  it("is signed by the wallet first and then the deposit key, and posted with both signatures and not the sponsor's", async () => {
    const world = makeWorld();
    world.sponsoredDepositLands(ATOMS);
    await deposit(world.env, { amount: AMOUNT });
    expect(world.presigned).toEqual([0]);
    expect(world.events.filter((event) => event === "sign")).toHaveLength(1);
    const posted = world.depositSponsor.posted[0];
    const has = (who: PublicKey) =>
      posted.signatures.find((entry) => entry.publicKey.equals(who))?.signature != null;
    expect(has(world.keypair.publicKey)).toBe(true);
    expect(has(world.depositKey.publicKey)).toBe(true);
    expect(has(sponsorKey(world))).toBe(false);
  });

  it("passes the guard as built, and refuses a different fee payer", async () => {
    const world = makeWorld();
    const built = txOf(sponsorKey(world), [...budget(), ...fundInstructions(world)]);
    expect(await refusalOf(world, built, fundShape(world))).toBeNull();
    const owner = txOf(wallet(world), [...budget(), ...fundInstructions(world)]);
    expect(await refusalOf(world, owner, fundShape(world))).toMatch(/sponsor is not the fee payer/);
    const stranger = txOf(Keypair.generate().publicKey, [...budget(), ...fundInstructions(world)]);
    expect(await refusalOf(world, stranger, fundShape(world))).toMatch(/fee payer/);
  });

  it("refuses wrong amounts: in either transfer, or a fee other than the asked one", async () => {
    const world = makeWorld();
    const shape = fundShape(world);
    for (const over of [
      { atoms: ATOMS + 1n },
      { relayFeeAtoms: RELAY_FEE + 1n },
      { sponsorFeeAtoms: SPONSOR_FEE + 1n },
    ]) {
      const built = txOf(sponsorKey(world), [...budget(), ...fundInstructions(world, over)]);
      expect(
        await refusalOf(world, built, shape),
        JSON.stringify(over, (_, v) => (typeof v === "bigint" ? v.toString() : v)),
      ).toMatch(/expected sponsored-fund/);
    }
  });

  it("refuses an extra, missing, reordered or redirected instruction, and an unasked compute budget", async () => {
    const world = makeWorld();
    const shape = fundShape(world);
    const good = fundInstructions(world);
    const extra = new TransactionInstruction({
      programId: PublicKey.unique(),
      keys: [{ pubkey: wallet(world), isSigner: true, isWritable: true }],
      data: Buffer.alloc(1),
    });
    const cases: Record<string, TransactionInstruction[]> = {
      extra: [...budget(), ...good, extra],
      assertion: [...budget(), ...good, lighthouse(world)],
      missing: [...budget(), ...good.slice(0, -1)],
      reordered: [...budget(), good[0], good[2], good[1]],
      redirected: [...budget(), ...fundInstructions(world, { key: Keypair.generate().publicKey })],
      "higher limit": [...budget(200_000), ...good],
      "higher price": [...budget(40_000, 60_000), ...good],
      "no budget": good,
    };
    for (const [name, instructions] of Object.entries(cases)) {
      expect(await refusalOf(world, txOf(sponsorKey(world), instructions), shape), name).toMatch(
        /expected sponsored-fund/,
      );
    }
  });
});

describe("a sponsored deposit resumed after each step", () => {
  const landed = (world: World, signature: string, rpc = world.solana) =>
    rpc.statuses.set(signature, { err: null, confirmationStatus: "finalized" });

  it("after the wallet's payment was sent but not yet seen: judged first, and nothing is sent twice", async () => {
    const world = makeWorld();
    world.solana.swallowAll();
    expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({ status: "waiting" });
    world.solana.clearPlans();
    const again = await deposit(world.env, { amount: AMOUNT, intent: resume(world) });
    expect(again).toMatchObject({ status: "waiting" });
    expect(new Set(world.solana.sent).size).toBe(1);
    expect(world.depositSponsor.sponsorCalls).toBe(1);
    expect(world.signed).toHaveLength(1);
    world.sponsorFundEffect(ATOMS)();
    landed(world, world.record()!.sends[0].signature);
    world.solana.script({ fate: "land", effect: world.keyRelayEffect(ATOMS) });
    world.rollup.script({ fate: "land", effect: world.depositEffect(ATOMS) });
    expect(await deposit(world.env, { amount: AMOUNT, intent: resume(world) })).toMatchObject({
      status: "done",
    });
    expect(world.depositSponsor.sponsorCalls).toBe(1);
    expect(world.signed).toHaveLength(1);
    expect(new Set(world.solana.sent).size).toBe(2);
  });

  it("after the payment landed and the key's move was sent but not yet seen: the move is judged, never sent again", async () => {
    const world = makeWorld();
    world.solana.script({ fate: "land", effect: world.sponsorFundEffect(ATOMS) });
    world.solana.swallowAll();
    expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({ status: "waiting" });
    world.solana.clearPlans();
    const relay = world.record()!.sends.find((send) => send.leg === "key-relay")!;
    expect(await deposit(world.env, { amount: AMOUNT, intent: resume(world) })).toMatchObject({
      status: "waiting",
    });
    expect(world.payments.deposits).toBe(1);
    world.keyRelayEffect(ATOMS)();
    landed(world, relay.signature);
    world.rollup.script({ fate: "land", effect: world.depositEffect(ATOMS) });
    expect(await deposit(world.env, { amount: AMOUNT, intent: resume(world) })).toMatchObject({
      status: "done",
    });
    expect(world.payments.deposits).toBe(1);
    expect(new Set(world.solana.sent).size).toBe(2);
    expect(world.events.filter((event) => event === "sign")).toHaveLength(1);
  });

  it("after the key's move landed but its balance is not shown yet: waits, credits nothing, then goes on", async () => {
    const world = makeWorld();
    world.solana.script(
      { fate: "land", effect: world.sponsorFundEffect(ATOMS) },
      { fate: "land", effect: world.keyRelayEffect(ATOMS, { settled: false }) },
    );
    const first = await deposit(world.env, { amount: AMOUNT });
    expect(first).toMatchObject({ status: "waiting" });
    expect((first as { message: string }).message).toMatch(/has not finished yet/);
    expect(world.rollup.sent).toEqual([]);
    world.settleKeyRelay(ATOMS);
    world.rollup.script({ fate: "land", effect: world.depositEffect(ATOMS) });
    expect(await deposit(world.env, { amount: AMOUNT, intent: resume(world) })).toMatchObject({
      status: "done",
    });
    expect(world.rollup.sent).toHaveLength(1);
    expect(world.payments.deposits).toBe(1);
  });

  it("after the key's deposit into the seat was sent but not yet seen: judged from the rollup, never sent again", async () => {
    const world = makeWorld();
    world.solana.script(
      { fate: "land", effect: world.sponsorFundEffect(ATOMS) },
      { fate: "land", effect: world.keyRelayEffect(ATOMS) },
    );
    world.rollup.swallowAll();
    expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({ status: "waiting" });
    world.rollup.clearPlans();
    expect(await deposit(world.env, { amount: AMOUNT, intent: resume(world) })).toMatchObject({
      status: "waiting",
    });
    expect(new Set(world.rollup.sent).size).toBe(1);
    world.depositEffect(ATOMS)();
    landed(world, world.record()!.seat!.signature!, world.rollup);
    expect(await deposit(world.env, { amount: AMOUNT, intent: resume(world) })).toMatchObject({
      status: "done",
    });
    expect(new Set(world.rollup.sent).size).toBe(1);
    expect(world.events.filter((event) => event === "sign")).toHaveLength(1);
  });

  it("after the wallet's payment can no longer land: the record is dropped and nothing moved", async () => {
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
});

describe("recovery of a sponsored deposit", () => {
  const stuckBeforeMove = async (world: World) => {
    world.solana.script({ fate: "land", effect: world.sponsorFundEffect(ATOMS) });
    world.payments.failWith = new PaymentsError("UNREACHABLE", "The fee service is not answering.");
    return deposit(world.env, { amount: AMOUNT });
  };

  it("with the USDC in the key's token account: says so, offers Try again and Return to wallet, and Try again needs no wallet", async () => {
    const world = makeWorld();
    const stuck = await stuckBeforeMove(world);
    expect(stuck).toMatchObject({ status: "refused", inKey: true });
    expect(outcomeLine("deposit", stuck, 6).text).toMatch(/safe in the deposit key/);
    const record = world.record()!;
    const attention = attentionOf(record, null, [record], false);
    expect(attention).toMatchObject({ resumable: true, returnable: true, staged: true });
    expect(actionsOf(attention)).toEqual(expect.arrayContaining(["resume", "return"]));
    world.payments.failWith = null;
    world.solana.script({ fate: "land", effect: world.keyRelayEffect(ATOMS) });
    world.rollup.script({ fate: "land", effect: world.depositEffect(ATOMS) });
    expect(await deposit(world.env, { amount: AMOUNT, intent: resume(world) })).toMatchObject({
      status: "done",
    });
    expect(world.events.filter((event) => event === "sign")).toHaveLength(1);
    expect(new Set(world.solana.sent).size).toBe(2);
  });

  it("with the USDC in the key's token account: Return to wallet is signed by the key and sponsored, with no wallet and no fee", async () => {
    const world = makeWorld();
    await stuckBeforeMove(world);
    const record = world.record()!;
    world.solana.script({
      fate: "land",
      effect: () => {
        world.solana.setToken(world.keyAccount, 0n);
        world.solana.setToken(world.wallet, world.solana.token(world.wallet) + ATOMS + RELAY_FEE);
      },
    });
    const outcome = await returnToWallet(world.env, {
      intent: { id: record.id, atoms: record.atoms },
    });
    expect(outcome).toMatchObject({ status: "done", atoms: ATOMS + RELAY_FEE });
    expect(world.depositSponsor.returnCalls).toBe(1);
    expect(world.events.filter((event) => event === "sign")).toHaveLength(1);
    const sent = Transaction.from(world.solana.rawSent[world.solana.rawSent.length - 1]);
    expect(sent.feePayer?.equals(sponsorKey(world))).toBe(true);
    expect(sent.verifySignatures()).toBe(true);
    const signers = sent.signatures
      .filter((entry) => entry.signature !== null)
      .map((entry) => entry.publicKey.toBase58())
      .sort();
    expect(signers).toEqual(
      [world.depositKey.publicKey.toBase58(), sponsorKey(world).toBase58()].sort(),
    );
    expect(world.rows.size).toBe(0);
  });

  it("refuses a return the service changed, and sends nothing", async () => {
    const world = makeWorld();
    await stuckBeforeMove(world);
    const record = world.record()!;
    const sentBefore = world.solana.sent.length;
    world.depositSponsor.tamper = (answer) => {
      const first = answer.signatures.find((entry) =>
        entry.publicKey.equals(world.depositKey.publicKey),
      )!;
      const changed = new Transaction({
        feePayer: answer.feePayer!,
        blockhash: answer.recentBlockhash!,
        lastValidBlockHeight: answer.lastValidBlockHeight!,
      }).add(...answer.instructions, ComputeBudgetProgram.setComputeUnitLimit({ units: 1 }));
      changed.addSignature(first.publicKey, first.signature!);
      changed.partialSign(world.depositSponsorSigner);
      return changed;
    };
    const outcome = await returnToWallet(world.env, {
      intent: { id: record.id, atoms: record.atoms },
    });
    expect(outcome).toMatchObject({ status: "refused", reason: "transaction-not-allowed" });
    expect(world.solana.sent.length).toBe(sentBefore);
  });

  it("once the key's move landed: Return to wallet is offered", async () => {
    const world = makeWorld();
    world.solana.script(
      { fate: "land", effect: world.sponsorFundEffect(ATOMS) },
      { fate: "land", effect: world.keyRelayEffect(ATOMS, { settled: false }) },
    );
    await deposit(world.env, { amount: AMOUNT });
    const record = world.record()!;
    expect(actionsOf(attentionOf(record, null, [record], true))).toContain("return");
  });

  it("with the USDC in the key's rollup balance after the program refused the deposit: Put it in my account needs no wallet", async () => {
    const world = makeWorld();
    world.solana.script(
      { fate: "land", effect: world.sponsorFundEffect(ATOMS) },
      { fate: "land", effect: world.keyRelayEffect(ATOMS) },
    );
    world.rollup.script({ fate: "fail", code: 6150 });
    const stranded = await deposit(world.env, { amount: AMOUNT });
    expect(stranded).toMatchObject({ status: "stranded" });
    expect(outcomeLine("deposit", stranded, 6).text).toMatch(/deposit key/);
    expect(world.rollup.token(world.keyAccount)).toBe(ATOMS);
    world.rollup.script({ fate: "land", effect: world.depositEffect(ATOMS) });
    expect(await recoverDepositKey(world.env)).toMatchObject({ status: "done", atoms: ATOMS });
    expect(world.events.filter((event) => event === "sign")).toHaveLength(1);
  });

  it("with the USDC in the key's rollup balance and the record kept: Try the deposit again credits it with no wallet and no second fee", async () => {
    const world = makeWorld();
    world.solana.script(
      { fate: "land", effect: world.sponsorFundEffect(ATOMS), commitment: "confirmed" },
      { fate: "land", effect: world.keyRelayEffect(ATOMS), commitment: "confirmed" },
    );
    world.rollup.script({ fate: "fail", code: 6150 });
    const stranded = await deposit(world.env, { amount: AMOUNT });
    expect(stranded).toMatchObject({ status: "stranded", recordKept: true });
    world.rollup.script({ fate: "land", effect: world.depositEffect(ATOMS) });
    expect(await deposit(world.env, { amount: AMOUNT, intent: resume(world) })).toMatchObject({
      status: "done",
    });
    expect(world.payments.deposits).toBe(1);
    expect(world.depositSponsor.sponsorCalls).toBe(1);
    expect(world.events.filter((event) => event === "sign")).toHaveLength(1);
  });
});

describe("a deposit begun by the earlier gasless route", () => {
  const landedOld = async () => {
    const world = makeWorld();
    world.solana.script({ fate: "land", effect: world.sponsoredDepositEffect(ATOMS) });
    const begun = await beginOldGasless(world.env, ATOMS);
    expect(begun).not.toHaveProperty("status");
    return world;
  };

  it("never asks the wallet to sign on the rollup when tried again, and says it can only be returned", async () => {
    const world = await landedOld();
    const signs = world.events.filter((event) => event === "sign").length;
    const outcome = await deposit(world.env, { amount: AMOUNT, intent: resume(world) });
    expect(outcome).toMatchObject({ status: "refused", reason: "legacy-deposit" });
    expect(outcomeLine("deposit", outcome, 6).text).toMatch(/can only be returned to your wallet/);
    expect(world.events.filter((event) => event === "sign")).toHaveLength(signs);
    expect(world.chains.every((chain) => chain === "solana:mainnet")).toBe(true);
    expect(world.rollup.sent).toEqual([]);
    expect(world.rows.size).toBe(1);
  });

  it("is offered the return, and Try again is explained", async () => {
    const world = await landedOld();
    const record = world.record()!;
    const attention = attentionOf(record, null, [record], false);
    expect(attention).toMatchObject({ returnOnly: true, returnable: true, keyed: false });
    expect(actionsOf(attention)).toEqual(expect.arrayContaining(["resume", "return"]));
  });

  it("does not turn a refused seat step of the earlier route into a wallet signature either", async () => {
    const world = await landedOld();
    world.rollup.setToken(world.wallet, ATOMS);
    const outcome = await deposit(world.env, { amount: AMOUNT, intent: resume(world) });
    expect(outcome).toMatchObject({ status: "refused", reason: "legacy-deposit" });
    expect(world.rollup.rawSent).toEqual([]);
  });
});

describe("what a sponsored deposit costs", () => {
  it("adds the deposit fee and the relay fee to the amount, and the least is what both services take", async () => {
    const world = makeWorld();
    const terms = await world.depositSponsor.terms();
    expect(sponsoredCost(world.env, ATOMS, terms, false)).toEqual({
      relayFee: RELAY_FEE,
      sponsorFee: SPONSOR_FEE,
      rentFee: 0n,
      total: ATOMS + RELAY_FEE + SPONSOR_FEE,
    });
    expect(sponsoredCost(world.env, ATOMS, terms, true)).toEqual({
      relayFee: RELAY_FEE,
      sponsorFee: SPONSOR_FEE,
      rentFee: RENT_FEE,
      total: ATOMS + RELAY_FEE + SPONSOR_FEE + RENT_FEE,
    });
    expect(minimumDepositAtoms(world.relay, terms)).toBe(800_000n);
    expect(minimumDepositAtoms(world.relay, { ...terms, minAtoms: 0n })).toBe(world.relay.minAtoms);
  });
});

describe("the sponsored compute limit", () => {
  const MEASURED_DEPOSIT_UNITS = 20_026;
  const MEASURED_WALLET_ASSERTION_UNITS = 10_952;
  const ACCOUNT_STATE_MARGIN = 1.1;

  it("leaves room for the assertion Phantom appends, plus a tenth for account state, or deposits fail with ComputationalBudgetExceeded", () => {
    expect(SPONSORED_COMPUTE_UNITS).toBeGreaterThanOrEqual(
      (MEASURED_DEPOSIT_UNITS + MEASURED_WALLET_ASSERTION_UNITS) * ACCOUNT_STATE_MARGIN,
    );
  });

  it("stays within the most Solana lets a transaction ask for", () => {
    expect(SPONSORED_COMPUTE_UNITS).toBeLessThanOrEqual(MAX_COMPUTE_UNITS);
  });
});

describe("a mainnet deposit under the deposit service's v2 terms", () => {
  const V2_TERMS = {
    sponsor: PublicKey.unique().toBase58(),
    maxComputeUnits: 1_400_000,
    maxMicroLamportsPerCu: 1_000_000_000_000,
    feeAtoms: "10000",
    rentFeeAtoms: "150000",
    minAtoms: "1000000",
  };

  const worldWithV2Terms = async () => {
    const world = makeWorld();
    const parsed = await createDepositSponsorApi({
      baseUrl: "https://deposit.test",
      fetch: (async () =>
        new Response(
          JSON.stringify({ ...V2_TERMS, sponsor: sponsorKey(world).toBase58() }),
        )) as unknown as typeof fetch,
    }).terms();
    world.depositSponsor.feeAtoms = parsed.feeAtoms;
    world.depositSponsor.rentFeeAtoms = parsed.rentFeeAtoms;
    world.depositSponsor.minAtoms = parsed.minAtoms;
    world.depositSponsor.maxComputeUnits = parsed.maxComputeUnits;
    world.depositSponsor.maxMicroLamportsPerCu = parsed.maxMicroLamportsPerCu;
    return world;
  };

  it("accepts Phantom appending one Lighthouse instruction and raising the limit to 71,119", async () => {
    const world = await worldWithV2Terms();
    world.walletBehaviour.replace = phantomLike(world, { units: 71_119, assertions: 1 });
    world.sponsoredDepositLands(ATOMS);
    expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({ status: "done" });
    expect(world.unitCaps).toEqual([1_400_000]);
    expect(world.priceCaps).toEqual([1_000_000_000_000]);
  });

  it("accepts Solflare adding two Lighthouse instructions, raising the limit to 100,000 and the price to 500,000", async () => {
    const world = await worldWithV2Terms();
    world.walletBehaviour.replace = phantomLike(world, {
      units: 100_000,
      assertions: 2,
      price: 500_000,
    });
    world.sponsoredDepositLands(ATOMS);
    expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({ status: "done" });
    expect(world.unitCaps).toEqual([1_400_000]);
    expect(world.priceCaps).toEqual([1_000_000_000_000]);
  });
});

describe("a refusal by the deposit service", () => {
  it("reports which kind of refusal it was on the deposit_result event, and never its text", async () => {
    const world = makeWorld();
    world.depositSponsor.sponsor = async () => {
      throw new DepositSponsorError(
        "REFUSED",
        "The deposit service refused it: the priority fee is too high. Nothing was sent.",
        "priority_fee",
      );
    };
    const outcome = await deposit(world.env, { amount: AMOUNT });
    expect(outcome).toMatchObject({ status: "refused", sponsorRefusal: "priority_fee" });
    const tracking = captureTracking();
    track("deposit_result", depositResultData(outcome));
    expect(tracking).toHaveBeenCalledWith("deposit_result", {
      result: "refused",
      refusal: "priority_fee",
      v: "dev",
    });
  });

  it("sends no refusal for a transfer that was not refused by the service", () => {
    expect(depositResultData({ status: "busy" })).toEqual({ result: "busy" });
    expect(depositResultData({ status: "refused" })).toEqual({ result: "refused" });
  });
});
