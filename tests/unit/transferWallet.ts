import {
  ComputeBudgetProgram,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { signChecked } from "@/lib/rollup/ownerSend";
import { WALLET_ASSERTION_PROGRAM } from "@/lib/rollup/signedCheck";
import type { ComputeCaps } from "@/lib/transfer/computeBudget";
import { keypairOwnerSigner } from "@/lib/wallet/ownerSigner";
import type { World } from "./transferWorld";

export const lighthouse = (world: World, names: PublicKey = world.wallet) =>
  new TransactionInstruction({
    programId: new PublicKey(WALLET_ASSERTION_PROGRAM),
    keys: [{ pubkey: names, isSigner: false, isWritable: false }],
    data: Buffer.alloc(8),
  });

interface PhantomLike {
  units: number;
  assertions?: number;
  price?: number;
  names?: PublicKey;
}

/** What Phantom does to a transaction: it sets the compute unit limit (and, when `price` is given, the price), appends `assertions` assertions and signs. The result goes through the real signed check with the caps the flow names. */
export function phantomLike(
  world: World,
  { units, assertions = 1, price, names }: PhantomLike,
): (built: Transaction, caps?: ComputeCaps) => Promise<Transaction> {
  return (built, caps) => {
    const instructions = built.instructions.map((instruction, at) => {
      if (at === 0) return ComputeBudgetProgram.setComputeUnitLimit({ units });
      if (at === 1 && price !== undefined) {
        return ComputeBudgetProgram.setComputeUnitPrice({ microLamports: price });
      }
      return instruction;
    });
    const widened = new Transaction({
      feePayer: built.feePayer!,
      blockhash: built.recentBlockhash!,
      lastValidBlockHeight: built.lastValidBlockHeight!,
    }).add(...instructions, ...Array.from({ length: assertions }, () => lighthouse(world, names)));
    widened.partialSign(world.keypair);
    const wallet = {
      ...keypairOwnerSigner(world.keypair),
      signTransaction: async () => widened,
    };
    return signChecked(wallet, built, "solana:mainnet", caps);
  };
}
