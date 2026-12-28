import { Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { WALLET_ASSERTION_PROGRAM } from "@/lib/rollup/signedCheck";
import { describe, expect, it, vi } from "vitest";
import { MAINNET_PINS } from "@/lib/rollup/pins";
import { mainnetOwnerSigner } from "@/lib/rollup/mainnetOwner";
import { keypairOwnerSigner, type OwnerSigner } from "@/lib/wallet/ownerSigner";
import {
  createMainnetTransferEnv,
  mainnetTransferPins,
  type ExchangeFacts,
} from "@/lib/transfer/mainnetEnv";
import { withComputeBudget } from "@/lib/transfer/computeBudget";
import { fundKeyInstructions } from "@/lib/transfer/depositKey";
import type { Journal } from "@/lib/transfer/journal";
import type { SolanaRpc } from "@/lib/transfer/solanaRpc";

const ATOMS = 2_500_000n;
const mint = new PublicKey(MAINNET_PINS.usdcMint);

const exchange = (overrides: Partial<ExchangeFacts> = {}): ExchangeFacts => ({
  paused: false,
  minSeatDeposit: 0n,
  sealed: false,
  token: { mint, custodyNonce: 7n },
  perpMarketIds: [0],
  ...overrides,
});

const rpc = {} as SolanaRpc;
const journal = {} as Journal;

function setup(wallet: (keypair: Keypair) => OwnerSigner = keypairOwnerSigner) {
  const keypair = Keypair.generate();
  const connected = wallet(keypair);
  const guarded = mainnetOwnerSigner(connected, "https://rpc.invalid", {
    solana: { getGenesisHash: async () => MAINNET_PINS.solanaGenesis },
    rollupIdentity: async () => MAINNET_PINS.validator,
  });
  return { keypair, connected, guarded };
}

const parts = (signer: OwnerSigner, facts: ExchangeFacts = exchange()) => ({
  signer,
  solana: rpc,
  rollup: rpc,
  rollupEndpoint: "https://rollup.invalid/path?token=secret",
  depositKey: Keypair.generate(),
  simUrl: "https://sim.invalid",
  accountOpen: async () => true,
  confirmSeat: async () => true,
  readExchange: async () => facts,
  journal,
  ownerAuth: "transaction" as "message" | "transaction" | "unknown",
});

const FUND_KEY = Keypair.generate();

/** A payment of the owner's tokens to a deposit key, the shape the owner's wallet signs on Solana. */
function fundTransfer(owner: PublicKey) {
  return new Transaction({
    feePayer: owner,
    blockhash: PublicKey.unique().toBase58(),
    lastValidBlockHeight: 100,
  }).add(
    ...withComputeBudget(
      fundKeyInstructions({
        owner,
        key: FUND_KEY.publicKey,
        mint,
        decimals: 6,
        atoms: ATOMS,
        lamports: 0,
      }),
    ),
  );
}

const fundShape = (atoms = ATOMS) =>
  ({ kind: "key-fund", atoms, key: FUND_KEY.publicKey, decimals: 6, lamports: 0 }) as const;

describe("the mainnet transfer env", () => {
  it("is made from the pins: program, USDC mint, validator and six decimals", async () => {
    const { guarded } = setup();
    const env = await createMainnetTransferEnv(parts(guarded));
    expect(env.pins.programId.toBase58()).toBe(MAINNET_PINS.programId);
    expect(env.mint.toBase58()).toBe(MAINNET_PINS.usdcMint);
    expect(env.validator.toBase58()).toBe(MAINNET_PINS.validator);
    expect(env.decimals).toBe(6);
    expect(env.owner.equals(guarded.publicKey)).toBe(true);
    expect(mainnetTransferPins().mint.equals(mint)).toBe(true);
  });

  it("carries the owner auth it was given, and makes no env at all for an unknown one", async () => {
    const { guarded } = setup();
    expect((await createMainnetTransferEnv(parts(guarded))).ownerAuth).toBe("transaction");
    expect(
      (await createMainnetTransferEnv({ ...parts(guarded), ownerAuth: "message" })).ownerAuth,
    ).toBe("message");
    await expect(
      createMainnetTransferEnv({ ...parts(guarded), ownerAuth: "unknown" }),
    ).rejects.toThrow(/could not be read/);
  });

  it("refuses an exchange whose collateral token is not the pinned mint", async () => {
    const { guarded } = setup();
    const other = { mint: Keypair.generate().publicKey, custodyNonce: 7n };
    await expect(
      createMainnetTransferEnv(parts(guarded, exchange({ token: other }))),
    ).rejects.toThrow(/not the pinned mint/);
  });

  it("carries what a transfer names on the next layout, read once when the env is made", async () => {
    const { guarded } = setup();
    const layout = {
      pages: { riskPages: [0], poolPages: undefined, principal: true, woundDown: [] },
      profitWaitSeconds: 3_600,
      settledAt: [0n],
    };
    let reads = 0;
    const readNextLayout = async () => {
      reads += 1;
      return layout;
    };
    const next = await createMainnetTransferEnv({
      ...parts(guarded, exchange({ layout: "next" })),
      readNextLayout,
    });
    expect(next.exchange.next).toEqual(layout);
    expect(reads).toBe(1);
    const current = await createMainnetTransferEnv({
      ...parts(guarded, exchange({ layout: "current" })),
      readNextLayout,
    });
    expect(current.exchange.next).toBeNull();
    expect(reads).toBe(1);
  });

  it("refuses a signer that is not the network-checked one", async () => {
    const { connected } = setup();
    await expect(createMainnetTransferEnv(parts(connected))).rejects.toThrow(
      /network-checked wallet signer/,
    );
  });

  it("refuses a transaction that is not the transfer asked for, before the wallet is asked", async () => {
    const { guarded, keypair } = setup();
    const signTransaction = vi.spyOn(guarded, "signTransaction");
    const env = await createMainnetTransferEnv(parts(guarded));
    const owner = keypair.publicKey;
    const wrongAmount = fundTransfer(owner);
    await expect(
      env.signChecked(wrongAmount, fundShape(ATOMS + 1n), "solana:mainnet"),
    ).rejects.toThrow(/Refusing to sign/);
    expect(signTransaction).not.toHaveBeenCalled();
  });

  it("signs no rollup transaction at all where the deployment takes the owner's consent as a message, whatever the shape", async () => {
    const { guarded, keypair } = setup();
    const signTransaction = vi.spyOn(guarded, "signTransaction");
    const env = await createMainnetTransferEnv({ ...parts(guarded), ownerAuth: "message" });
    await expect(env.signChecked(fundTransfer(keypair.publicKey), fundShape())).rejects.toThrow(
      /takes no wallet-signed rollup transaction/,
    );
    expect(signTransaction).not.toHaveBeenCalled();
  });

  it("signs the expected transaction and checks what the wallet returns", async () => {
    const { guarded, keypair } = setup();
    const env = await createMainnetTransferEnv(parts(guarded));
    const signed = await env.signChecked(
      fundTransfer(keypair.publicKey),
      fundShape(),
      "solana:mainnet",
    );
    expect(signed.signatures.some((entry) => entry.signature !== null)).toBe(true);
  });

  it("refuses a wallet that hands back the very transaction it was given", async () => {
    const { guarded, keypair } = setup((pair) => ({
      publicKey: pair.publicKey,
      signMessage: async () => new Uint8Array(64),
      signTransaction: async (transaction) => {
        transaction.partialSign(pair);
        return transaction;
      },
    }));
    const env = await createMainnetTransferEnv(parts(guarded));
    await expect(
      env.signChecked(fundTransfer(keypair.publicKey), fundShape(), "solana:mainnet"),
    ).rejects.toThrow(/Nothing was sent/);
  });

  it("tolerates the wallet's assertions on a mainnet send and refuses them on a rollup send", async () => {
    const { guarded, keypair } = setup((pair) => ({
      publicKey: pair.publicKey,
      signMessage: async () => new Uint8Array(64),
      signTransaction: async (transaction) => {
        const widened = Transaction.from(
          transaction.serialize({ requireAllSignatures: false, verifySignatures: false }),
        );
        widened.add(
          new TransactionInstruction({
            programId: new PublicKey(WALLET_ASSERTION_PROGRAM),
            keys: [{ pubkey: PublicKey.unique(), isSigner: false, isWritable: false }],
            data: Buffer.from([1]),
          }),
        );
        widened.partialSign(pair);
        return widened;
      },
    }));
    const env = await createMainnetTransferEnv(parts(guarded));
    const shape = fundShape();
    const built = fundTransfer(keypair.publicKey);
    const signed = await env.signChecked(built, shape, "solana:mainnet");
    expect(signed.instructions).toHaveLength(built.instructions.length + 1);
    await expect(env.signChecked(fundTransfer(keypair.publicKey), shape)).rejects.toThrow(
      /it added 1 instruction.*Nothing was sent/,
    );
  });

  it("refuses a wallet that changes the message it signs", async () => {
    const { guarded, keypair } = setup((pair) => ({
      publicKey: pair.publicKey,
      signMessage: async () => new Uint8Array(64),
      signTransaction: async (transaction) => {
        const changed = Transaction.from(
          transaction.serialize({ requireAllSignatures: false, verifySignatures: false }),
        );
        changed.recentBlockhash = PublicKey.unique().toBase58();
        changed.partialSign(pair);
        return changed;
      },
    }));
    const env = await createMainnetTransferEnv(parts(guarded));
    await expect(
      env.signChecked(fundTransfer(keypair.publicKey), fundShape(), "solana:mainnet"),
    ).rejects.toThrow(/changed the transaction/);
  });
});

describe("the payment to the deposit key through the wallet", () => {
  it("has the wallet sign it alone, as a plain transaction with the owner its only signer", async () => {
    const { guarded, keypair } = setup();
    const key = Keypair.generate();
    const env = await createMainnetTransferEnv({ ...parts(guarded), depositKey: key });
    const atoms = 2_500_000n;
    const lamports = 3_000_000;
    const transaction = new Transaction({
      feePayer: keypair.publicKey,
      blockhash: PublicKey.unique().toBase58(),
      lastValidBlockHeight: 100,
    }).add(
      ...withComputeBudget(
        fundKeyInstructions({
          owner: keypair.publicKey,
          key: key.publicKey,
          mint,
          decimals: 6,
          atoms,
          lamports,
        }),
      ),
    );
    const signed = await env.signChecked(
      transaction,
      { kind: "key-fund", atoms, key: key.publicKey, decimals: 6, lamports },
      "solana:mainnet",
    );
    const signers = signed.signatures.filter((entry) => entry.signature !== null);
    expect(signers.map((entry) => entry.publicKey.toBase58())).toEqual([
      keypair.publicKey.toBase58(),
    ]);
    expect(signed.verifySignatures()).toBe(true);
  });
});
