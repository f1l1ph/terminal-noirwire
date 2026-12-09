import { describe, expect, it } from "vitest";
import {
  ComputeBudgetProgram,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { signedDiffers, WALLET_ASSERTION_PROGRAM } from "@/lib/rollup/signedCheck";
import { SPONSOR_MAX_COMPUTE_UNITS } from "@/lib/transfer/computeBudget";
import { deposit } from "@/lib/transfer/deposit";
import { fundSponsoredInstructions, returnSponsoredInstructions } from "@/lib/transfer/depositKey";
import { signableRefusal, type TransferShape } from "@/lib/transfer/guard";
import { returnKeyLeftover } from "@/lib/transfer/keyReturn";
import { returnToWallet } from "@/lib/transfer/returnToWallet";
import { associatedTokenAddress, TOKEN_PROGRAM } from "@/lib/transfer/tokenAccounts";
import { PaymentsError } from "@/lib/transfer/payments";
import { RELAY_FEE, RENT_FEE, SPONSOR_FEE, USDC, makeWorld, type World } from "./transferWorld";

const ATOMS = 2_500_000n;
const AMOUNT = "2.5";
const ASSOCIATED_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const SYSTEM = "11111111111111111111111111111111";

const budget = () => [
  ComputeBudgetProgram.setComputeUnitLimit({ units: 25_000 }),
  ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 }),
];

const txOf = (feePayer: PublicKey, instructions: TransactionInstruction[]) =>
  new Transaction({
    feePayer,
    blockhash: PublicKey.unique().toBase58(),
    lastValidBlockHeight: 100,
  }).add(...instructions);

const sponsorOf = (world: World) => world.depositSponsorSigner.publicKey;

const refusalOf = (world: World, transaction: Transaction, shape: TransferShape) =>
  signableRefusal(
    { pins: world.pins, owner: world.keypair.publicKey, token: world.token },
    transaction,
    shape,
  );

const describeInstruction = (instruction: TransactionInstruction) => ({
  program: instruction.programId.toBase58(),
  keys: instruction.keys.map((key) => [key.pubkey.toBase58(), key.isSigner, key.isWritable]),
  data: Buffer.from(instruction.data).toString("hex"),
});

const checkedTransfer = (
  source: PublicKey,
  mint: PublicKey,
  destination: PublicKey,
  authority: PublicKey,
  atoms: bigint,
) => {
  const data = Buffer.alloc(10);
  data[0] = 12;
  data.writeBigUInt64LE(atoms, 1);
  data[9] = 6;
  return {
    program: TOKEN_PROGRAM.toBase58(),
    keys: [
      [source.toBase58(), false, true],
      [mint.toBase58(), false, false],
      [destination.toBase58(), false, true],
      [authority.toBase58(), true, false],
    ],
    data: data.toString("hex"),
  };
};

const createAccount = (
  payer: PublicKey,
  account: PublicKey,
  owner: PublicKey,
  mint: PublicKey,
  /** Whether the account's wallet signs too, as the deposit key does on the wallet's payment. */
  ownerSigns = false,
) => ({
  program: ASSOCIATED_PROGRAM,
  keys: [
    [payer.toBase58(), true, true],
    [account.toBase58(), false, true],
    [owner.toBase58(), ownerSigns, false],
    [mint.toBase58(), false, false],
    [SYSTEM, false, false],
    [TOKEN_PROGRAM.toBase58(), false, false],
  ],
  data: "01",
});

const fundParts = (world: World, create: boolean) => ({
  owner: world.keypair.publicKey,
  key: world.depositKey.publicKey,
  sponsor: sponsorOf(world),
  mint: world.pins.mint,
  decimals: 6,
  atoms: ATOMS,
  relayFeeAtoms: RELAY_FEE,
  sponsorFeeAtoms: create ? SPONSOR_FEE + RENT_FEE : SPONSOR_FEE,
  createAccount: create,
});

const fundShape = (world: World, create: boolean): TransferShape => ({
  kind: "sponsored-fund",
  atoms: ATOMS,
  relayFeeAtoms: RELAY_FEE,
  sponsorFeeAtoms: create ? SPONSOR_FEE + RENT_FEE : SPONSOR_FEE,
  createAccount: create,
  key: world.depositKey.publicKey,
  sponsor: sponsorOf(world),
  decimals: 6,
  units: 25_000,
  maxUnits: 50_000,
  microLamports: 50_000,
});

const BALANCE = 2_300_000n;

const returnParts = (world: World, create: boolean) => ({
  owner: world.keypair.publicKey,
  key: world.depositKey.publicKey,
  sponsor: sponsorOf(world),
  mint: world.pins.mint,
  decimals: 6,
  atoms: BALANCE,
  createAccount: create,
  rentFeeAtoms: RENT_FEE,
});

const returnShape = (world: World, create: boolean): TransferShape => ({
  kind: "sponsored-return",
  atoms: BALANCE,
  createAccount: create,
  rentFeeAtoms: RENT_FEE,
  key: world.depositKey.publicKey,
  sponsor: sponsorOf(world),
  decimals: 6,
  units: 25_000,
  microLamports: 50_000,
});

describe("the wallet's payment, by whether the key's account exists", () => {
  it("shape (a), the account exists: the creation names the key but the wallet is its payer, and the sponsor's fee is alone", () => {
    const world = makeWorld();
    const mint = world.pins.mint;
    const owner = world.keypair.publicKey;
    const ownerAccount = associatedTokenAddress(owner, mint);
    const keyAccount = associatedTokenAddress(world.depositKey.publicKey, mint);
    expect(fundSponsoredInstructions(fundParts(world, false)).map(describeInstruction)).toEqual([
      createAccount(owner, keyAccount, world.depositKey.publicKey, mint, true),
      checkedTransfer(ownerAccount, mint, keyAccount, owner, ATOMS + RELAY_FEE),
      checkedTransfer(
        ownerAccount,
        mint,
        associatedTokenAddress(sponsorOf(world), mint),
        owner,
        SPONSOR_FEE,
      ),
    ]);
  });

  it("shape (b), the account is missing: the sponsor makes it and is paid its fee and the setup fee", () => {
    const world = makeWorld();
    const mint = world.pins.mint;
    const owner = world.keypair.publicKey;
    const ownerAccount = associatedTokenAddress(owner, mint);
    const keyAccount = associatedTokenAddress(world.depositKey.publicKey, mint);
    expect(fundSponsoredInstructions(fundParts(world, true)).map(describeInstruction)).toEqual([
      createAccount(sponsorOf(world), keyAccount, world.depositKey.publicKey, mint, true),
      checkedTransfer(ownerAccount, mint, keyAccount, owner, ATOMS + RELAY_FEE),
      checkedTransfer(
        ownerAccount,
        mint,
        associatedTokenAddress(sponsorOf(world), mint),
        owner,
        SPONSOR_FEE + RENT_FEE,
      ),
    ]);
  });

  it("the guard accepts exactly the shape built, and refuses the other one's instructions", async () => {
    const world = makeWorld();
    for (const create of [true, false]) {
      const built = txOf(sponsorOf(world), [
        ...budget(),
        ...fundSponsoredInstructions(fundParts(world, create)),
      ]);
      expect(await refusalOf(world, built, fundShape(world, create)), String(create)).toBeNull();
      expect(await refusalOf(world, built, fundShape(world, !create)), String(create)).toMatch(
        /expected sponsored-fund/,
      );
    }
  });

  it("refuses a creation the shape does not ask for, a rent fee on shape (a), and a missing setup fee on shape (b)", async () => {
    const world = makeWorld();
    const withCreation = txOf(sponsorOf(world), [
      ...budget(),
      ...fundSponsoredInstructions(fundParts(world, true)).slice(0, 1),
      ...fundSponsoredInstructions(fundParts(world, false)),
    ]);
    expect(await refusalOf(world, withCreation, fundShape(world, false))).toMatch(/expected/);
    const richFee = txOf(sponsorOf(world), [
      ...budget(),
      ...fundSponsoredInstructions({
        ...fundParts(world, false),
        sponsorFeeAtoms: SPONSOR_FEE + RENT_FEE,
      }),
    ]);
    expect(await refusalOf(world, richFee, fundShape(world, false))).toMatch(/expected/);
    const noSetupFee = txOf(sponsorOf(world), [
      ...budget(),
      ...fundSponsoredInstructions({ ...fundParts(world, true), sponsorFeeAtoms: SPONSOR_FEE }),
    ]);
    expect(await refusalOf(world, noSetupFee, fundShape(world, true))).toMatch(/expected/);
  });
});

describe("the return, by whether the owner's account exists", () => {
  it("shape (a), the account exists: one transfer of the whole balance and no fee", () => {
    const world = makeWorld();
    const mint = world.pins.mint;
    const key = world.depositKey.publicKey;
    expect(returnSponsoredInstructions(returnParts(world, false)).map(describeInstruction)).toEqual(
      [
        checkedTransfer(
          associatedTokenAddress(key, mint),
          mint,
          associatedTokenAddress(world.keypair.publicKey, mint),
          key,
          BALANCE,
        ),
      ],
    );
  });

  it("shape (b), the account is missing: the sponsor makes it, and the key pays it the setup fee out of the balance", () => {
    const world = makeWorld();
    const mint = world.pins.mint;
    const key = world.depositKey.publicKey;
    const source = associatedTokenAddress(key, mint);
    const owner = world.keypair.publicKey;
    const ownerAccount = associatedTokenAddress(owner, mint);
    expect(returnSponsoredInstructions(returnParts(world, true)).map(describeInstruction)).toEqual([
      createAccount(sponsorOf(world), ownerAccount, owner, mint),
      checkedTransfer(source, mint, ownerAccount, key, BALANCE - RENT_FEE),
      checkedTransfer(source, mint, associatedTokenAddress(sponsorOf(world), mint), key, RENT_FEE),
    ]);
  });

  it("the guard accepts exactly the shape built, and refuses the other one's instructions or another split", async () => {
    const world = makeWorld();
    for (const create of [true, false]) {
      const built = txOf(sponsorOf(world), [
        ...budget(),
        ...returnSponsoredInstructions(returnParts(world, create)),
      ]);
      expect(await refusalOf(world, built, returnShape(world, create)), String(create)).toBeNull();
      expect(await refusalOf(world, built, returnShape(world, !create)), String(create)).toMatch(
        /expected sponsored-return/,
      );
    }
    const dearer = txOf(sponsorOf(world), [
      ...budget(),
      ...returnSponsoredInstructions({ ...returnParts(world, true), rentFeeAtoms: RENT_FEE + 1n }),
    ]);
    expect(await refusalOf(world, dearer, returnShape(world, true))).toMatch(/expected/);
  });
});

describe("a deposit whose key's account exists", () => {
  it("gets shape (a): the wallet pays for the creation, no setup fee is paid, and still one wallet signature, the wallet first", async () => {
    const world = makeWorld();
    world.solana.setToken(world.keyAccount, 0n);
    world.solana.script(
      { fate: "land", effect: world.sponsorFundEffect(ATOMS, { rent: false }) },
      { fate: "land", effect: world.keyRelayEffect(ATOMS) },
    );
    world.rollup.script({ fate: "land", effect: world.depositEffect(ATOMS) });
    expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({ status: "done" });
    const sent = Transaction.from(world.solana.rawSent[0]);
    expect(sent.instructions).toHaveLength(5);
    const creation = sent.instructions[2];
    expect(creation.programId.toBase58()).toBe(ASSOCIATED_PROGRAM);
    expect(creation.keys[0].pubkey.equals(world.keypair.publicKey)).toBe(true);
    expect(creation.keys[2].pubkey.equals(world.depositKey.publicKey)).toBe(true);
    expect(world.solana.token(world.wallet)).toBe(100n * USDC - ATOMS - RELAY_FEE - SPONSOR_FEE);
    expect(world.events.filter((event) => event === "sign")).toHaveLength(1);
    expect(world.chains).toEqual(["solana:mainnet"]);
    expect(world.presigned).toEqual([0]);
  });

  it("still completes with a wallet that appends assertions and raises the compute limit, on shape (a)", async () => {
    const world = makeWorld();
    world.solana.setToken(world.keyAccount, 0n);
    world.walletBehaviour.replace = (built) => {
      const builtMessage = built.serializeMessage();
      const instructions = built.instructions.map((instruction, at) =>
        at === 0 ? ComputeBudgetProgram.setComputeUnitLimit({ units: 45_000 }) : instruction,
      );
      const widened = new Transaction({
        feePayer: built.feePayer!,
        blockhash: built.recentBlockhash!,
        lastValidBlockHeight: built.lastValidBlockHeight!,
      }).add(
        ...instructions,
        new TransactionInstruction({
          programId: new PublicKey(WALLET_ASSERTION_PROGRAM),
          keys: [{ pubkey: world.wallet, isSigner: false, isWritable: false }],
          data: Buffer.alloc(8),
        }),
      );
      widened.partialSign(world.keypair);
      const why = signedDiffers(
        built,
        builtMessage,
        widened,
        world.keypair.publicKey,
        true,
        SPONSOR_MAX_COMPUTE_UNITS,
      );
      if (why) throw new Error(why);
      return widened;
    };
    world.solana.script(
      { fate: "land", effect: world.sponsorFundEffect(ATOMS, { rent: false }) },
      { fate: "land", effect: world.keyRelayEffect(ATOMS) },
    );
    world.rollup.script({ fate: "land", effect: world.depositEffect(ATOMS) });
    expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({ status: "done" });
    expect(Transaction.from(world.solana.rawSent[0]).instructions).toHaveLength(6);
  });

  it("is refused when the wallet cannot cover the setup fee a first deposit adds, and not when the account exists", async () => {
    const first = makeWorld();
    first.fund({ onSolana: ATOMS + RELAY_FEE + SPONSOR_FEE });
    expect(await deposit(first.env, { amount: AMOUNT })).toMatchObject({
      status: "refused",
      reason: "insufficient-usdc",
    });
    expect((await deposit(first.env, { amount: AMOUNT })) as { message: string }).toMatchObject({
      message: expect.stringMatching(/one-time account setup fee/),
    });
    const later = makeWorld();
    later.fund({ onSolana: ATOMS + RELAY_FEE + SPONSOR_FEE });
    later.solana.setToken(later.keyAccount, 0n);
    later.solana.script(
      { fate: "land", effect: later.sponsorFundEffect(ATOMS, { rent: false }) },
      { fate: "land", effect: later.keyRelayEffect(ATOMS) },
    );
    later.rollup.script({ fate: "land", effect: later.depositEffect(ATOMS) });
    expect(await deposit(later.env, { amount: AMOUNT })).toMatchObject({ status: "done" });
  });

  it("refuses terms whose setup fee is above the pinned maximum, before the wallet is asked", async () => {
    const world = makeWorld();
    world.depositSponsor.rentFeeAtoms = RENT_FEE + 1n;
    expect(await deposit(world.env, { amount: AMOUNT })).toMatchObject({
      status: "refused",
      reason: "sponsor-unavailable",
    });
    expect(world.events).toEqual([]);
  });
});

describe("a return to a wallet whose USDC account is gone", () => {
  const stuck = async (world: World) => {
    world.solana.script({ fate: "land", effect: world.sponsorFundEffect(ATOMS) });
    world.payments.failWith = new PaymentsError("UNREACHABLE", "down");
    await deposit(world.env, { amount: AMOUNT });
    world.payments.failWith = null;
    return world.record()!;
  };

  it("makes shape (b): the sponsor makes the account and the key pays the setup fee out of what it returns", async () => {
    const world = makeWorld();
    const record = await stuck(world);
    world.solana.accounts.delete(world.wallet.toBase58());
    world.solana.script({ fate: "land", effect: world.sponsorReturnEffect({ rent: true }) });
    const outcome = await returnToWallet(world.env, {
      intent: { id: record.id, atoms: record.atoms },
    });
    expect(outcome).toMatchObject({ status: "done" });
    const sent = Transaction.from(world.solana.rawSent[world.solana.rawSent.length - 1]);
    expect(sent.instructions).toHaveLength(5);
    expect(sent.instructions[2].programId.toBase58()).toBe(ASSOCIATED_PROGRAM);
    expect(world.solana.token(world.wallet)).toBe(ATOMS + RELAY_FEE - RENT_FEE);
  });

  it("makes shape (a) when the account exists, and charges nothing", async () => {
    const world = makeWorld();
    const record = await stuck(world);
    const before = world.solana.token(world.wallet);
    world.solana.script({ fate: "land", effect: world.sponsorReturnEffect() });
    await returnToWallet(world.env, { intent: { id: record.id, atoms: record.atoms } });
    const sent = Transaction.from(world.solana.rawSent[world.solana.rawSent.length - 1]);
    expect(sent.instructions).toHaveLength(3);
    expect(world.solana.token(world.wallet)).toBe(before + ATOMS + RELAY_FEE);
  });

  it("refuses plainly when the balance is no more than the setup fee, and sends nothing", async () => {
    const world = makeWorld();
    const record = await stuck(world);
    world.solana.setToken(world.keyAccount, RENT_FEE);
    world.solana.accounts.delete(world.wallet.toBase58());
    const sentBefore = world.solana.sent.length;
    const outcome = await returnToWallet(world.env, {
      intent: { id: record.id, atoms: record.atoms },
    });
    expect(outcome).toMatchObject({ status: "refused", reason: "key-short" });
    expect((outcome as { message: string }).message).toMatch(/one-time .* USDC fee/);
    expect(world.solana.sent.length).toBe(sentBefore);
    expect(world.depositSponsor.returnCalls).toBe(0);
  });
});

describe("the key's withdrawal from the rollup when the shape is not the expected one", () => {
  it("says plainly that it is not available right now and to try again later", async () => {
    const world = makeWorld();
    world.delegateKey(ATOMS);
    world.payments.change = (instructions) => instructions.slice(0, -1);
    const outcome = await returnKeyLeftover(world.env);
    expect(outcome).toMatchObject({ status: "refused", reason: "key-return-stopped" });
    expect((outcome as { message: string }).message).toMatch(
      /not available right now.*Try again later/,
    );
    expect(world.solana.sent).toEqual([]);
  });
});
