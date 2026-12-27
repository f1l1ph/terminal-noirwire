import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, type Connection, type TransactionInstruction } from "@solana/web3.js";
import { Instructions, InstructionsV4 } from "@noirwire/orderbook";
import { keypairOwnerSigner } from "@/lib/wallet/ownerSigner";

const sent: TransactionInstruction[][] = [];

vi.mock("@/lib/rollup/ownerSend", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rollup/ownerSend")>()),
  sendOwnerSigned: async (_connection: unknown, instructions: TransactionInstruction[]) => {
    sent.push(instructions);
    return "signature";
  },
}));

afterEach(() => {
  sent.length = 0;
});

const OWNER = Keypair.generate();
const connection = {} as Connection;

async function installed(next: boolean) {
  const { freshOrderKeys, installOrderKeys, PACKAGE_PROGRAM_ID } = await import("@/lib/rollup/sdk");
  const keys = freshOrderKeys(new Uint8Array(32).fill(3));
  await installOrderKeys(connection, keypairOwnerSigner(OWNER), keys, PACKAGE_PROGRAM_ID, next);
  return { keys, programId: PACKAGE_PROGRAM_ID };
}

describe("installing order keys signed by the owner", () => {
  it("sends the next layout's replacement while the exchange runs the next layout", async () => {
    const { keys, programId } = await installed(true);
    const wanted = new InstructionsV4(programId).setOrderKeys(OWNER.publicKey, keys.publicKeys);
    expect(sent).toHaveLength(1);
    expect(Buffer.from(sent[0][0].data)).toEqual(Buffer.from(wanted.data));
  });

  it("sends the current layout's replacement otherwise", async () => {
    const { keys, programId } = await installed(false);
    const wanted = new Instructions(programId).setOrderKeys(OWNER.publicKey, keys.publicKeys);
    expect(Buffer.from(sent[0][0].data)).toEqual(Buffer.from(wanted.data));
  });
});
