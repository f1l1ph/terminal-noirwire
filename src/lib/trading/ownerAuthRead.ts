import type { OwnerAuth } from "./types";

/**
 * How the deployment takes the owner's consent, as the three answers a caller
 * may act on: `message`, `transaction`, or `unknown` when the read failed. A
 * failed read is never turned into `transaction`: that would send a deposit
 * down the route that needs a wallet-signed rollup transaction on a
 * deployment that takes none, after the wallet had already paid for it.
 */
export type OwnerAuthRead = OwnerAuth | "unknown";

/** Reads the answer, giving `unknown` for a read that rejects. */
export async function readOwnerAuth(read: () => Promise<OwnerAuth>): Promise<OwnerAuthRead> {
  try {
    const answer = await read();
    return answer === "message" || answer === "transaction" ? answer : "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * The owner auth a transfer env is made under. A transfer that moves money
 * needs an explicit answer read successfully: `null` (still loading) and
 * `unknown` (the read failed, being retried) refuse, so nothing is asked of the
 * fee service or the wallet. A read of what a record already shows
 * (`recovery`) may go on without one; it is made under the conservative
 * `message`, which picks no route and lets the wallet sign nothing on the
 * rollup.
 */
export function envOwnerAuth(answer: OwnerAuthRead | null, recovery = false): OwnerAuth {
  if (answer === "message" || answer === "transaction") return answer;
  if (recovery) return "message";
  throw new Error(
    answer === "unknown"
      ? "The deployment's settings could not be read, so no transfer is started. It is tried again; wait a moment."
      : "Still loading the account settings. Try again in a moment.",
  );
}

/** Whether `answer` is one a transfer may be started on. */
export const ownerAuthResolved = (answer: OwnerAuthRead | null): answer is OwnerAuth =>
  answer === "message" || answer === "transaction";
