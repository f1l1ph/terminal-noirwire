import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, Message, SystemProgram, Transaction } from "@solana/web3.js";
import { signChecked, SignedTransactionRefused } from "@/lib/rollup/ownerSend";
import { keypairOwnerSigner, type OwnerSigner } from "@/lib/wallet/ownerSigner";
import { captureTracking } from "./trackedEvents";

const BLOCKHASH = "11111111111111111111111111111111";
const LABEL = "wallet changed the transaction: capture";

function build(owner: Keypair) {
  return new Transaction({
    feePayer: owner.publicKey,
    blockhash: BLOCKHASH,
    lastValidBlockHeight: 1,
  }).add(
    SystemProgram.transfer({
      fromPubkey: owner.publicKey,
      toPubkey: Keypair.generate().publicKey,
      lamports: 1_000,
    }),
  );
}

/** A wallet that appends an instruction of its own before signing. */
function addingSigner(owner: Keypair): OwnerSigner {
  const honest = keypairOwnerSigner(owner);
  return {
    publicKey: owner.publicKey,
    signMessage: honest.signMessage,
    async signTransaction(tx) {
      const copy = Transaction.from(
        tx.serialize({ requireAllSignatures: false, verifySignatures: false }),
      );
      copy.add(
        SystemProgram.transfer({
          fromPubkey: owner.publicKey,
          toPubkey: Keypair.generate().publicKey,
          lamports: 1,
        }),
      );
      copy.signatures = [];
      copy.partialSign(owner);
      return copy;
    },
  };
}

const expectRefused = (owner: Keypair, chain?: "solana:mainnet") =>
  expect(signChecked(addingSigner(owner), build(owner), chain)).rejects.toBeInstanceOf(
    SignedTransactionRefused,
  );

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("signChecked capture of a refused wallet change", () => {
  it("logs the refusal, chain, built and returned messages and the signers, without signatures, and still throws", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const owner = Keypair.generate();
    const built = build(owner);
    const builtMessage = built.serializeMessage();

    await expect(signChecked(addingSigner(owner), built, "solana:mainnet")).rejects.toBeInstanceOf(
      SignedTransactionRefused,
    );

    expect(info).toHaveBeenCalledTimes(1);
    const [label, capture] = info.mock.calls[0];
    expect(label).toBe(LABEL);
    expect(capture.reason).toContain("it added 1 instruction");
    expect(capture.chain).toBe("solana:mainnet");
    expect(capture.builtMessageBase64).toBe(Buffer.from(builtMessage).toString("base64"));
    const returned = Message.from(Buffer.from(capture.signedMessageBase64, "base64"));
    expect(returned.instructions).toHaveLength(2);
    expect(capture.signers).toEqual([{ publicKey: owner.publicKey.toBase58(), signed: true }]);
    expect(JSON.stringify(capture)).not.toContain("signature");
  });

  it("logs a Solana mainnet transfer in a production build too, and still throws", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const info = vi.spyOn(console, "info").mockImplementation(() => {});

    await expectRefused(Keypair.generate(), "solana:mainnet");

    expect(info).toHaveBeenCalledTimes(1);
  });

  it("logs nothing for a rollup transaction in a production build, and still throws", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const info = vi.spyOn(console, "info").mockImplementation(() => {});

    await expectRefused(Keypair.generate());

    expect(info).not.toHaveBeenCalled();
  });

  it("still refuses when logging itself throws", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {
      throw new Error("console unavailable");
    });

    await expectRefused(Keypair.generate(), "solana:mainnet");
  });

  it("counts the refusal as wallet_tx_changed, with the rule and closed buckets only, on either chain", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const umamiTrack = captureTracking();
    const owner = Keypair.generate();

    await expectRefused(owner, "solana:mainnet");
    await expectRefused(owner);

    expect(umamiTrack.mock.calls).toEqual([
      [
        "wallet_tx_changed",
        {
          rule: "unknown_program",
          chain: "mainnet",
          added: "1",
          lighthouse: "no",
          limit: "none",
          v: "dev",
        },
      ],
      [
        "wallet_tx_changed",
        {
          rule: "unknown_program",
          chain: "rollup",
          added: "1",
          lighthouse: "no",
          limit: "none",
          v: "dev",
        },
      ],
    ]);
  });

  it("still refuses when the tracker throws", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.stubGlobal("window", {
      umami: {
        track: () => {
          throw new Error("blocked");
        },
      },
    });
    await expectRefused(Keypair.generate(), "solana:mainnet");
  });

  it("sends the rule and chain alone when the returned transaction cannot be read", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const umamiTrack = captureTracking();
    const owner = Keypair.generate();
    const unreadable: OwnerSigner = {
      ...keypairOwnerSigner(owner),
      signTransaction: async () => new Transaction(),
    };

    await expect(signChecked(unreadable, build(owner), "solana:mainnet")).rejects.toBeInstanceOf(
      SignedTransactionRefused,
    );

    expect(umamiTrack.mock.calls).toEqual([
      ["wallet_tx_changed", { rule: "fee_payer", chain: "mainnet", v: "dev" }],
    ]);
  });

  it("logs nothing when the wallet returns the transaction it was given", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const owner = Keypair.generate();

    await signChecked(keypairOwnerSigner(owner), build(owner));

    expect(info).not.toHaveBeenCalled();
  });
});
