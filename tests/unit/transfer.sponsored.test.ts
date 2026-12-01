import { describe, expect, it } from "vitest";
import { EPHEMERAL_SPL_TOKEN_PROGRAM_ID } from "@magicblock-labs/ephemeral-rollups-sdk";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import nacl from "tweetnacl";
import { MAINNET_RELAY } from "@/lib/rollup/pins";
import { mainnetRelayTerms, type BuiltTransaction } from "@/lib/transfer/payments";
import {
  relayFeeInstruction,
  signedSponsoredRefusal,
  sponsoredRefusal,
  type SponsoredContext,
  type SponsoredPlan,
} from "@/lib/transfer/sponsored";
import { base58Of } from "@/lib/transfer/send";
import { TOKEN_PROGRAM, associatedTokenAddress } from "@/lib/transfer/tokenAccounts";
import { RELAY_FEE, makeWorld, type World } from "./transferWorld";

const ATOMS = 2_500_000n;

const contextOf = (world: World): SponsoredContext => ({
  owner: world.keypair.publicKey,
  mint: world.pins.mint,
  validator: world.pins.validator,
  relay: world.relay,
});

const request = (world: World, atoms = ATOMS) => ({
  owner: world.keypair.publicKey,
  mint: world.pins.mint,
  validator: world.pins.validator,
  atoms,
});

const depositPlan: SponsoredPlan = { kind: "deposit", atoms: ATOMS };
const withdrawPlan: SponsoredPlan = { kind: "withdraw", atoms: ATOMS };

/** The instruction of the ephemeral token program that carries `discriminator`. */
const setupIndex = (instructions: TransactionInstruction[], discriminator: number) =>
  instructions.findIndex(
    (instruction) =>
      instruction.programId.equals(EPHEMERAL_SPL_TOKEN_PROGRAM_ID) &&
      instruction.data[0] === discriminator,
  );

const without = (instructions: TransactionInstruction[], ...discriminators: number[]) =>
  instructions.filter(
    (instruction) =>
      !(
        instruction.programId.equals(EPHEMERAL_SPL_TOKEN_PROGRAM_ID) &&
        discriminators.includes(instruction.data[0]) &&
        instruction.data.length <= 33
      ),
  );

const refusalOf = async (
  world: World,
  built: BuiltTransaction,
  plan: SponsoredPlan,
): Promise<string | null> => {
  const judged = await sponsoredRefusal(contextOf(world), built, plan);
  return "refusal" in judged ? judged.refusal : null;
};

describe("the pinned terms of the fee service", () => {
  it("pins the sponsor, its USDC account, the fee and the minimum", () => {
    const terms = mainnetRelayTerms();
    expect(terms.sponsor.toBase58()).toBe("CrankS2fXgMGvQJ3VBrZmRfGrfogDY6pq5YcgkPEpSNf");
    expect(terms.feeAccount.toBase58()).toBe("Dvny9JH6iDMrttxgzrHixa9o4T7GuHx3AhSduSwr16xu");
    expect(terms.feeAtoms).toBe(200_000n);
    expect(terms.minAtoms).toBe(500_000n);
    expect(MAINNET_RELAY.cluster).toBe("mainnet-private");
  });

  it("pays the fee to the sponsor's own USDC token account, as read on mainnet", () => {
    const terms = mainnetRelayTerms();
    const usdc = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
    expect(associatedTokenAddress(terms.sponsor, usdc).equals(terms.feeAccount)).toBe(true);
  });
});

describe("a deposit the service built", () => {
  it("is accepted when it is exactly what this build would make", async () => {
    const world = makeWorld();
    const built = await world.payments.deposit(request(world));
    const judged = await sponsoredRefusal(contextOf(world), built, depositPlan);
    expect(judged).toHaveProperty("verified");
    if ("verified" in judged) {
      const decoded = Transaction.from(Buffer.from(built.transactionBase64, "base64"));
      expect(judged.verified.signature).toBe(base58Of(decoded.signatures[0].signature!));
      expect(judged.verified.lastValidBlockHeight).toBe(built.lastValidBlockHeight);
    }
  });

  it("has the shape the service was observed to build: the fee, then four instructions of the token program", async () => {
    const world = makeWorld();
    const built = await world.payments.deposit(request(world));
    const transaction = Transaction.from(Buffer.from(built.transactionBase64, "base64"));
    expect(transaction.instructions.map((ix) => ix.programId.toBase58().slice(0, 4))).toEqual([
      "Toke",
      "SPLx",
      "SPLx",
      "SPLx",
      "SPLx",
    ]);
    expect(transaction.instructions[0].data.toString("hex")).toBe("03400d030000000000");
    expect(transaction.instructions.map((ix) => ix.data[0])).toEqual([3, 0, 6, 4, 24]);
  });

  it.each([
    ["the account initialisation", [0]],
    ["the delegation of the balance account", [4]],
    ["both", [0, 4]],
  ])("is accepted when the service leaves out %s", async (_name, drop) => {
    const world = makeWorld();
    world.payments.change = (instructions) => without(instructions, ...drop);
    const built = await world.payments.deposit(request(world));
    expect(await refusalOf(world, built, depositPlan)).toBeNull();
  });

  it("is refused when the service leaves out anything else", async () => {
    const world = makeWorld();
    world.payments.change = (instructions) => without(instructions, 6);
    const built = await world.payments.deposit(request(world));
    expect(await refusalOf(world, built, depositPlan)).toMatch(/instruction/);
  });

  it("is refused when the fee payer is not the pinned sponsor", async () => {
    const world = makeWorld();
    world.payments.impostor = Keypair.generate();
    const built = await world.payments.deposit(request(world));
    expect(await refusalOf(world, built, depositPlan)).toBe("the fee payer is not the sponsor");
  });

  it("is refused without the sponsor's signature", async () => {
    const world = makeWorld();
    world.payments.unsigned = true;
    const built = await world.payments.deposit(request(world));
    expect(await refusalOf(world, built, depositPlan)).toMatch(/sponsor's signature is missing/);
  });

  it("is refused when the sponsor's signature is over another message", async () => {
    const world = makeWorld();
    const built = await world.payments.deposit(request(world));
    const other = await world.payments.deposit(request(world, ATOMS + 1n));
    const raw = Buffer.from(built.transactionBase64, "base64");
    const otherRaw = Buffer.from(other.transactionBase64, "base64");
    otherRaw.copy(raw, 1, 1, 65);
    expect(
      await refusalOf(world, { ...built, transactionBase64: raw.toString("base64") }, depositPlan),
    ).toMatch(/sponsor's signature is missing or does not match/);
  });

  it("is refused with an extra instruction", async () => {
    const world = makeWorld();
    world.payments.change = (instructions) => [
      ...instructions,
      SystemProgram.transfer({
        fromPubkey: world.keypair.publicKey,
        toPubkey: Keypair.generate().publicKey,
        lamports: 1,
      }),
    ];
    const built = await world.payments.deposit(request(world));
    expect(await refusalOf(world, built, depositPlan)).toMatch(/has 6 instructions/);
  });

  it("is refused with an instruction of a program that is not allowed", async () => {
    const world = makeWorld();
    const foreign = Keypair.generate().publicKey;
    world.payments.change = (instructions) => [
      ...instructions,
      new TransactionInstruction({ programId: foreign, keys: [], data: Buffer.alloc(0) }),
    ];
    const built = await world.payments.deposit(request(world));
    expect(await refusalOf(world, built, depositPlan)).toBe(
      `it runs program ${foreign.toBase58()}, which is not allowed`,
    );
  });

  it("is refused when it approves a delegate over the owner's token account", async () => {
    const world = makeWorld();
    const ata = associatedTokenAddress(world.keypair.publicKey, world.pins.mint);
    const approve = Buffer.alloc(9);
    approve[0] = 4;
    approve.writeBigUInt64LE(1_000_000_000n, 1);
    world.payments.change = (instructions) => [
      ...instructions,
      new TransactionInstruction({
        programId: TOKEN_PROGRAM,
        keys: [
          { pubkey: ata, isSigner: false, isWritable: true },
          { pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: false },
          { pubkey: world.keypair.publicKey, isSigner: true, isWritable: false },
        ],
        data: approve,
      }),
    ];
    const built = await world.payments.deposit(request(world));
    expect(await refusalOf(world, built, depositPlan)).not.toBeNull();
  });

  it("is refused when it hands the owner's token account to another authority", async () => {
    const world = makeWorld();
    const ata = associatedTokenAddress(world.keypair.publicKey, world.pins.mint);
    const setAuthority = Buffer.concat([
      Buffer.from([6, 2, 1]),
      Keypair.generate().publicKey.toBuffer(),
    ]);
    world.payments.change = (instructions) => [
      new TransactionInstruction({
        programId: TOKEN_PROGRAM,
        keys: [
          { pubkey: ata, isSigner: false, isWritable: true },
          { pubkey: world.keypair.publicKey, isSigner: true, isWritable: false },
        ],
        data: setAuthority,
      }),
      ...instructions,
    ];
    const built = await world.payments.deposit(request(world));
    expect(await refusalOf(world, built, depositPlan)).toMatch(/does not start with exactly/);
  });

  it("is refused when the fee is one atom too much, or one too little", async () => {
    for (const fee of [RELAY_FEE + 1n, RELAY_FEE - 1n]) {
      const world = makeWorld();
      world.payments.change = ([, ...rest]) => [
        relayFeeInstruction(
          associatedTokenAddress(world.keypair.publicKey, world.pins.mint),
          world.relay.feeAccount,
          world.keypair.publicKey,
          fee,
        ),
        ...rest,
      ];
      const built = await world.payments.deposit(request(world));
      expect(await refusalOf(world, built, depositPlan)).toMatch(/does not start with exactly/);
    }
  });

  it("is refused when the fee goes to another account", async () => {
    const world = makeWorld();
    world.payments.change = ([, ...rest]) => [
      relayFeeInstruction(
        associatedTokenAddress(world.keypair.publicKey, world.pins.mint),
        Keypair.generate().publicKey,
        world.keypair.publicKey,
        RELAY_FEE,
      ),
      ...rest,
    ];
    const built = await world.payments.deposit(request(world));
    expect(await refusalOf(world, built, depositPlan)).toMatch(/does not start with exactly/);
  });

  it("is refused when the fee is taken from an account that is not the owner's token account", async () => {
    const world = makeWorld();
    world.payments.change = ([, ...rest]) => [
      relayFeeInstruction(
        Keypair.generate().publicKey,
        world.relay.feeAccount,
        world.keypair.publicKey,
        RELAY_FEE,
      ),
      ...rest,
    ];
    const built = await world.payments.deposit(request(world));
    expect(await refusalOf(world, built, depositPlan)).toMatch(/does not start with exactly/);
  });

  it("is refused when it moves another amount than was asked", async () => {
    const world = makeWorld();
    const built = await world.payments.deposit(request(world, ATOMS + 1n));
    expect(await refusalOf(world, built, depositPlan)).toBe(
      "instruction 5 is not the one expected",
    );
  });

  it("is refused when it is built for another mint", async () => {
    const world = makeWorld();
    const built = await world.payments.deposit({ ...request(world), mint: PublicKey.unique() });
    expect(await refusalOf(world, built, depositPlan)).not.toBeNull();
  });

  it("is refused when it delegates to another validator, even when it says it is the pinned one", async () => {
    const world = makeWorld();
    const built = await world.payments.deposit({
      ...request(world),
      validator: PublicKey.unique(),
    });
    expect(await refusalOf(world, built, depositPlan)).toMatch(/validator/);
    const lying = { ...built, validator: world.pins.validator.toBase58() };
    expect(await refusalOf(world, lying, depositPlan)).not.toBeNull();
  });

  it("is refused when its shuttle accounts are not those derived from its shuttle number", async () => {
    const world = makeWorld();
    world.payments.change = (instructions) => {
      const at = setupIndex(instructions, 24);
      const keys = instructions[at].keys.map((key, index) =>
        index === 2 ? { ...key, pubkey: Keypair.generate().publicKey } : key,
      );
      const changed = new TransactionInstruction({
        programId: instructions[at].programId,
        keys,
        data: instructions[at].data,
      });
      return instructions.map((instruction, index) => (index === at ? changed : instruction));
    };
    const built = await world.payments.deposit(request(world));
    expect(await refusalOf(world, built, depositPlan)).toBe(
      "instruction 5 is not the one expected",
    );
  });

  it("is refused when an account flag differs, which changes the message", async () => {
    const world = makeWorld();
    world.payments.change = (instructions) => {
      const at = setupIndex(instructions, 24);
      const keys = instructions[at].keys.map((key, index) =>
        index === 1 ? { ...key, isWritable: false } : key,
      );
      const changed = new TransactionInstruction({
        programId: instructions[at].programId,
        keys,
        data: instructions[at].data,
      });
      return instructions.map((instruction, index) => (index === at ? changed : instruction));
    };
    const built = await world.payments.deposit(request(world));
    expect(await refusalOf(world, built, depositPlan)).not.toBeNull();
  });

  it("is refused when the service says it is not bound for Solana, is not legacy, or is the other kind", async () => {
    const world = makeWorld();
    const built = await world.payments.deposit(request(world));
    expect(await refusalOf(world, { ...built, sendTo: "ephemeral" }, depositPlan)).toBe(
      "it is not bound for Solana",
    );
    expect(await refusalOf(world, { ...built, version: "v0" }, depositPlan)).toBe(
      "it is not a legacy transaction",
    );
    expect(await refusalOf(world, { ...built, kind: "withdraw" }, depositPlan)).toMatch(
      /not a deposit/,
    );
  });

  it("is refused when it names another validator, no validator, or another rollup endpoint", async () => {
    const world = makeWorld();
    const built = await world.payments.deposit(request(world));
    expect(
      await refusalOf(world, { ...built, validator: PublicKey.unique().toBase58() }, depositPlan),
    ).toMatch(/validator/);
    expect(await refusalOf(world, { ...built, validator: undefined }, depositPlan)).toMatch(
      /validator/,
    );
    expect(
      await refusalOf(
        world,
        { ...built, sendRpcEndpoint: "https://elsewhere.example" },
        depositPlan,
      ),
    ).toMatch(/endpoint/);
    expect(
      await refusalOf(world, { ...built, sendRpcEndpoint: world.relay.rollupRpcUrl }, depositPlan),
    ).toBeNull();
  });

  it("is refused when the blockhash is not the one the service reported, or the bytes carry something extra", async () => {
    const world = makeWorld();
    const built = await world.payments.deposit(request(world));
    expect(
      await refusalOf(
        world,
        { ...built, recentBlockhash: PublicKey.unique().toBase58() },
        depositPlan,
      ),
    ).toMatch(/blockhash/);
    expect(
      await refusalOf(world, { ...built, transactionBase64: "AAAA" }, depositPlan),
    ).not.toBeNull();
  });
});

describe("a withdrawal the service built, its fee paid from the wallet's USDC", () => {
  it("is accepted when it is exactly what this build would make", async () => {
    const world = makeWorld();
    const built = await world.payments.withdraw(request(world));
    expect(await refusalOf(world, built, withdrawPlan)).toBeNull();
  });

  it("has the shape the service was observed to build: the fee, then three instructions of the token program", async () => {
    const world = makeWorld();
    const built = await world.payments.withdraw(request(world));
    const transaction = Transaction.from(Buffer.from(built.transactionBase64, "base64"));
    expect(transaction.instructions.map((ix) => ix.data[0])).toEqual([3, 0, 4, 26]);
    expect(transaction.instructions[3].data.length).toBe(45);
    expect(transaction.instructions[3].data.readBigUInt64LE(5)).toBe(ATOMS);
  });

  it.each([
    ["the account initialisation", [0]],
    ["the delegation", [4]],
    ["both", [0, 4]],
  ])("is accepted when the service leaves out %s", async (_name, drop) => {
    const world = makeWorld();
    world.payments.change = (instructions) => without(instructions, ...drop);
    const built = await world.payments.withdraw(request(world));
    expect(await refusalOf(world, built, withdrawPlan)).toBeNull();
  });

  it("is refused when the amount differs by one atom", async () => {
    const world = makeWorld();
    const built = await world.payments.withdraw(request(world, ATOMS - 1n));
    expect(await refusalOf(world, built, withdrawPlan)).toBe(
      "instruction 4 is not the one expected",
    );
  });

  it("is refused when the fee is one atom off, paid elsewhere, or the fee payer is not the sponsor", async () => {
    const off = makeWorld();
    off.payments.change = ([, ...rest]) => [
      relayFeeInstruction(
        associatedTokenAddress(off.keypair.publicKey, off.pins.mint),
        off.relay.feeAccount,
        off.keypair.publicKey,
        RELAY_FEE + 1n,
      ),
      ...rest,
    ];
    expect(await refusalOf(off, await off.payments.withdraw(request(off)), withdrawPlan)).toMatch(
      /does not start with exactly/,
    );
    const elsewhere = makeWorld();
    elsewhere.payments.change = ([, ...rest]) => [
      relayFeeInstruction(
        associatedTokenAddress(elsewhere.keypair.publicKey, elsewhere.pins.mint),
        Keypair.generate().publicKey,
        elsewhere.keypair.publicKey,
        RELAY_FEE,
      ),
      ...rest,
    ];
    expect(
      await refusalOf(
        elsewhere,
        await elsewhere.payments.withdraw(request(elsewhere)),
        withdrawPlan,
      ),
    ).toMatch(/does not start with exactly/);
    const impostor = makeWorld();
    impostor.payments.impostor = Keypair.generate();
    expect(
      await refusalOf(impostor, await impostor.payments.withdraw(request(impostor)), withdrawPlan),
    ).toBe("the fee payer is not the sponsor");
  });

  it("is refused with an extra instruction, a missing one or another order", async () => {
    const extra = makeWorld();
    extra.payments.change = (instructions) => [
      ...instructions,
      SystemProgram.transfer({
        fromPubkey: extra.keypair.publicKey,
        toPubkey: Keypair.generate().publicKey,
        lamports: 1,
      }),
    ];
    expect(
      await refusalOf(extra, await extra.payments.withdraw(request(extra)), withdrawPlan),
    ).toMatch(/instructions/);
    const missing = makeWorld();
    missing.payments.change = (instructions) => instructions.slice(0, -1);
    expect(
      await refusalOf(missing, await missing.payments.withdraw(request(missing)), withdrawPlan),
    ).toMatch(/shuttle/);
    const reordered = makeWorld();
    reordered.payments.change = ([fee, init, delegate, shuttle]) => [fee, delegate, init, shuttle];
    expect(
      await refusalOf(
        reordered,
        await reordered.payments.withdraw(request(reordered)),
        withdrawPlan,
      ),
    ).toMatch(/not the one expected/);
  });

  it("is refused when it names another mint or another validator", async () => {
    const world = makeWorld();
    expect(
      await refusalOf(
        world,
        await world.payments.withdraw({ ...request(world), mint: PublicKey.unique() }),
        withdrawPlan,
      ),
    ).not.toBeNull();
    expect(
      await refusalOf(
        world,
        await world.payments.withdraw({ ...request(world), validator: PublicKey.unique() }),
        withdrawPlan,
      ),
    ).toMatch(/validator/);
  });
});

describe("the transaction the wallet hands back", () => {
  const verified = async (world: World) => {
    const built = await world.payments.deposit(request(world));
    const judged = await sponsoredRefusal(contextOf(world), built, depositPlan);
    if (!("verified" in judged)) throw new Error(judged.refusal);
    return judged.verified;
  };
  const owner = (world: World) => world.keypair.publicKey;

  it("is accepted when it is the verified message with both signatures", async () => {
    const world = makeWorld();
    const ready = await verified(world);
    const signed = Transaction.from(ready.transaction.serialize({ requireAllSignatures: false }));
    signed.partialSign(world.keypair);
    expect(signedSponsoredRefusal(ready, signed, owner(world), world.relay.sponsor)).toBeNull();
  });

  it("is refused when the wallet added an instruction, however harmless", async () => {
    const world = makeWorld();
    const ready = await verified(world);
    const widened = new Transaction({
      feePayer: world.relay.sponsor,
      blockhash: ready.transaction.recentBlockhash!,
      lastValidBlockHeight: ready.lastValidBlockHeight,
    }).add(
      ...ready.transaction.instructions,
      new TransactionInstruction({
        programId: new PublicKey("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95"),
        keys: [],
        data: Buffer.alloc(8),
      }),
    );
    widened.partialSign(world.keypair);
    expect(signedSponsoredRefusal(ready, widened, owner(world), world.relay.sponsor)).toMatch(
      /this wallet changed the transaction.*Nothing moved. Try again or use another wallet/,
    );
  });

  it("is refused when the sponsor's signature was changed or removed", async () => {
    const world = makeWorld();
    const ready = await verified(world);
    const signed = Transaction.from(ready.transaction.serialize({ requireAllSignatures: false }));
    signed.partialSign(world.keypair);
    const sponsor = signed.signatures.find((entry) => entry.publicKey.equals(world.relay.sponsor))!;
    sponsor.signature = Buffer.alloc(64, 7);
    expect(signedSponsoredRefusal(ready, signed, owner(world), world.relay.sponsor)).toMatch(
      /fee service's signature/,
    );
    sponsor.signature = null;
    expect(signedSponsoredRefusal(ready, signed, owner(world), world.relay.sponsor)).toMatch(
      /fee service's signature/,
    );
  });

  it("is refused without the owner's signature, or with one that does not verify", async () => {
    const world = makeWorld();
    const ready = await verified(world);
    const unsigned = Transaction.from(ready.transaction.serialize({ requireAllSignatures: false }));
    expect(signedSponsoredRefusal(ready, unsigned, owner(world), world.relay.sponsor)).toMatch(
      /owner's signature/,
    );
    const wrong = Transaction.from(ready.transaction.serialize({ requireAllSignatures: false }));
    const entry = wrong.signatures.find((each) => each.publicKey.equals(owner(world)))!;
    entry.signature = Buffer.from(nacl.sign.detached(ready.message, Keypair.generate().secretKey));
    expect(signedSponsoredRefusal(ready, wrong, owner(world), world.relay.sponsor)).toMatch(
      /owner's signature/,
    );
  });
});
