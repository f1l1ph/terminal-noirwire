import {
  toSolanaSend,
  type Journal,
  type JournalSend,
  type OperationInput,
  type SendLeg,
} from "./journal";
import {
  MISSING_RECHECK_MS,
  solanaVerdict,
  type SolanaReader,
  type SolanaSend,
  type SolanaVerdict,
} from "./verdicts";

/**
 * Judges a journaled send. The verdict reads the journal's own status, and a
 * fresh sighting as processed is written back before the verdict is returned,
 * so a crash right after cannot lose it.
 */
export async function judgeSend({
  journal,
  owner,
  id,
  connection,
  send,
  answer,
  clock,
}: {
  journal: Pick<Journal, "markSeen">;
  owner: string;
  id: string;
  connection: SolanaReader;
  send: JournalSend;
  answer?: string;
  /** Lets a send seen and since missing be looked at twice, apart; without it such a send stays unresolved. */
  clock?: { sleep(ms: number): Promise<void> };
}): Promise<SolanaVerdict> {
  const seen = toSolanaSend(send);
  let verdict = await solanaVerdict(connection, seen, answer, clock);
  if (seen.everProcessed && send.status === undefined) {
    await journal.markSeen(owner, id, send.signature, "processed");
  }
  if (verdict === "safe" && seen.blockhash) {
    verdict = await provenExpired(connection, seen, seen.blockhash, clock);
  }
  return verdict;
}

/**
 * How many blocks past the journaled bound the FINALIZED chain must be before
 * a send the fee service built is taken as unable to land. The bound comes
 * from our own node, which may be on a different backend from the service's, so
 * the margin is generous: a slower retry costs a wait, a second send while the
 * first can still land costs money.
 */
export const SPONSORED_FINAL_MARGIN_BLOCKS = 150;

/**
 * The extra proof a send built by the fee service needs before it is `safe`,
 * on top of the usual verdict. Every one of these must hold, and any read that
 * disagrees with another (a blockhash valid again, a height that went
 * backwards, a finalized height ahead of the confirmed one) leaves it `wait`:
 * - our node says its exact blockhash is no longer valid (it knew it when the
 *   send was made, so a node that never saw it cannot say this for it);
 * - the finalized height is past the bound plus `SPONSORED_FINAL_MARGIN_BLOCKS`;
 * - the signature is missing from a reply current to the finalized slot, twice,
 *   apart, with the finalized height and the blockhash's answer unchanged.
 */
async function provenExpired(
  connection: SolanaReader,
  send: SolanaSend,
  blockhash: string,
  clock: { sleep(ms: number): Promise<void> } | undefined,
): Promise<SolanaVerdict> {
  if (!connection.isBlockhashValid || !clock) return "wait";
  const invalid = async () =>
    !(await connection.isBlockhashValid!(blockhash, { commitment: "confirmed" })).value;
  if (!(await invalid())) return "wait";
  const finalizedHeight = await connection.getBlockHeight("finalized");
  if (finalizedHeight <= send.lastValidBlockHeight + SPONSORED_FINAL_MARGIN_BLOCKS) return "wait";
  if ((await connection.getBlockHeight("confirmed")) < finalizedHeight) return "wait";
  const missing = async (): Promise<SolanaVerdict | "absent"> => {
    const finalizedSlot = await connection.getSlot("finalized");
    const { context, value } = await connection.getSignatureStatus(send.signature, {
      searchTransactionHistory: true,
    });
    if (value) {
      if (value.confirmationStatus === "finalized") return value.err ? "failed" : "landed";
      return !value.err && value.confirmationStatus !== "processed" ? "landed" : "wait";
    }
    return context !== undefined && context.slot >= finalizedSlot ? "absent" : "wait";
  };
  const first = await missing();
  if (first !== "absent") return first;
  await clock.sleep(MISSING_RECHECK_MS);
  const second = await missing();
  if (second !== "absent") return second;
  if (!(await invalid())) return "wait";
  if ((await connection.getBlockHeight("finalized")) < finalizedHeight) return "wait";
  return "safe";
}

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** `bytes` as base58, which is how Solana writes a signature. */
export function base58Of(bytes: Uint8Array): string {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros += 1;
  const digits: number[] = [];
  for (const byte of bytes.subarray(zeros)) {
    let carry = byte;
    for (let place = 0; place < digits.length; place += 1) {
      carry += digits[place] * 256;
      digits[place] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }
  return `${"1".repeat(zeros)}${digits
    .reverse()
    .map((digit) => BASE58[digit])
    .join("")}`;
}

const SIGNATURE_BYTES = 64;

/** The transaction's own first signature, read from the signed wire bytes. */
export function signatureOf(signedTx: Uint8Array): string {
  const count = signedTx[0];
  if (!count || count >= 0x80 || signedTx.length < 1 + SIGNATURE_BYTES) {
    throw new Error("The transaction is not signed");
  }
  const signature = signedTx.subarray(1, 1 + SIGNATURE_BYTES);
  if (signature.every((byte) => byte === 0)) throw new Error("The transaction is not signed");
  return base58Of(signature);
}

/**
 * Writes the send down, and only when that write has completed calls
 * `broadcast`. If the write throws, nothing is broadcast: a send that is not
 * on record could land with no way to find it again.
 */
export async function recordThenBroadcast<T>({
  journal,
  owner,
  op,
  lastValidBlockHeight,
  before,
  moved,
  leg,
  blockhash,
  shuttle,
  signedTx,
  broadcast,
}: {
  journal: Pick<Journal, "record">;
  owner: string;
  op: Omit<OperationInput, "sends">;
  lastValidBlockHeight: number;
  /** The owner's token account on Solana before this send, and what it moves, in atoms as decimal text. */
  before: string;
  moved: string;
  /** Which step of a deposit through the deposit key this send is, when it is one. */
  leg?: SendLeg;
  /** What a send built by the fee service also records: its blockhash and its shuttle account. */
  blockhash?: string;
  shuttle?: string;
  signedTx: Uint8Array;
  broadcast: (signedTx: Uint8Array) => Promise<T>;
}): Promise<{ signature: string; result: T }> {
  if (!Number.isSafeInteger(lastValidBlockHeight) || lastValidBlockHeight <= 0) {
    throw new Error("The send has no valid last block height, so it cannot be judged later");
  }
  const signature = signatureOf(signedTx);
  await journal.record(owner, {
    ...op,
    sends: [
      {
        signature,
        lastValidBlockHeight,
        before,
        moved,
        ...(leg ? { leg } : {}),
        ...(blockhash ? { blockhash } : {}),
        ...(shuttle ? { shuttle } : {}),
      },
    ],
  });
  return { signature, result: await broadcast(signedTx) };
}
