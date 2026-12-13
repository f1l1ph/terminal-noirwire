import {
  ComputeBudgetProgram,
  Message,
  Transaction,
  type PublicKey,
  type TransactionInstruction,
} from "@solana/web3.js";
import nacl from "tweetnacl";
import type { WalletTxAdded, WalletTxLighthouse, WalletTxLimit, WalletTxRule } from "../analytics";
import {
  computeUnitLimitOf,
  computeUnitPriceOf,
  computeUnitsFor,
  type ComputeCaps,
} from "../transfer/computeBudget";

/** The program a wallet appends its own assertions with: they only check account state after execution and fail the transaction if it differs, and move no funds. */
export const WALLET_ASSERTION_PROGRAM = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95";

const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((byte, index) => byte === b[index]);

/** An instruction as the message lists it: program, data and the ordered account keys, without per-instruction flags (a message has only one status per account). */
const listed = (message: Message, instruction: Message["instructions"][number]) =>
  [
    message.accountKeys[instruction.programIdIndex].toBase58(),
    instruction.data,
    ...instruction.accounts.map((index) => message.accountKeys[index].toBase58()),
  ].join("|");

const requiredSigners = (message: Message) =>
  message.accountKeys
    .slice(0, message.header.numRequiredSignatures)
    .map((key) => key.toBase58())
    .sort();

/**
 * How a signed compute budget instruction differs in value from ours: "accepted"
 * when it is our limit set to any value from 1 up to `unitCap` or our price set
 * to at most `maxMicroLamports` (when that is given), a rule when it is over
 * its cap or a limit of 0, and null when it is not a changed value of ours at
 * all.
 */
function changedBudgetValue(
  ours: TransactionInstruction,
  theirs: TransactionInstruction,
  unitCap: number,
  maxMicroLamports: number | undefined,
): "accepted" | WalletTxRule | null {
  const was = computeUnitLimitOf(ours);
  const now = computeUnitLimitOf(theirs);
  if (was !== null && now !== null && now !== was) {
    if (now === 0) return "instruction_changed";
    return now <= unitCap ? "accepted" : "limit_over_cap";
  }
  const price = computeUnitPriceOf(theirs);
  if (maxMicroLamports !== undefined && computeUnitPriceOf(ours) !== null && price !== null) {
    return price <= maxMicroLamports ? "accepted" : "price_over_cap";
  }
  return null;
}

/**
 * The rule `signedMessage` breaks as a policy over `builtMessage`, or null
 * when it keeps it, judged on the message, where an account has one signer
 * and one writable status for every instruction:
 * - the same fee payer, blockhash and required signers (count and keys), so
 *   no signer is added and no account of ours changes its signer status;
 * - each of our instructions in our order, with the same program, data and
 *   account keys, except that our compute budget instructions may carry other
 *   values: the compute unit limit set to any value from 1 up to the
 *   allowance for our instruction count (or `caps.maxUnits` when that is
 *   lower), and, only when `caps.maxMicroLamports` is given, the compute unit
 *   price set to any value at most that cap;
 * - any number of instructions of the assertion program anywhere between,
 *   before or after them: they only check state; but when the fee payer is not
 *   `owner` (a sponsor pays), none of them may name the fee payer's account,
 *   because the sponsor's authority must never reach an instruction the
 *   wallet added;
 * - every account of ours keeps exactly its writable status.
 */
function brokenAssertionRule(
  builtMessage: Uint8Array,
  signedMessage: Uint8Array,
  owner: PublicKey,
  caps: ComputeCaps = {},
): WalletTxRule | null {
  let before: Message;
  let after: Message;
  try {
    before = Message.from(builtMessage);
    after = Message.from(signedMessage);
  } catch {
    return "unparsable";
  }
  if (!before.accountKeys[0].equals(after.accountKeys[0])) return "fee_payer";
  if (before.recentBlockhash !== after.recentBlockhash) return "blockhash";
  if (
    before.header.numRequiredSignatures !== after.header.numRequiredSignatures ||
    requiredSigners(before).join() !== requiredSigners(after).join()
  ) {
    return "signers";
  }
  const ours = new Map(before.accountKeys.map((key, index) => [key.toBase58(), index]));
  for (const [index, key] of after.accountKeys.entries()) {
    const was = ours.get(key.toBase58());
    if (was !== undefined && before.isAccountWritable(was) !== after.isAccountWritable(index)) {
      return "account_flags";
    }
  }
  const mine = before.instructions.map((instruction) => listed(before, instruction));
  const ourInstructions = Transaction.populate(before).instructions;
  const theirInstructions = Transaction.populate(after).instructions;
  const allowance = computeUnitsFor(
    ourInstructions.filter((each) => !each.programId.equals(ComputeBudgetProgram.programId)).length,
  );
  const unitCap = caps.maxUnits === undefined ? allowance : Math.min(allowance, caps.maxUnits);
  const sponsored = !after.accountKeys[0].equals(owner);
  let next = 0;
  for (const [index, instruction] of after.instructions.entries()) {
    const program = after.accountKeys[instruction.programIdIndex].toBase58();
    if (next < mine.length && listed(after, instruction) === mine[next]) {
      next += 1;
      continue;
    }
    const changed =
      next < mine.length
        ? changedBudgetValue(
            ourInstructions[next],
            theirInstructions[index],
            unitCap,
            caps.maxMicroLamports,
          )
        : null;
    if (changed === "accepted") {
      next += 1;
    } else if (changed) {
      return changed;
    } else if (program !== WALLET_ASSERTION_PROGRAM) {
      return next < mine.length && program === ourInstructions[next].programId.toBase58()
        ? "instruction_changed"
        : "unknown_program";
    } else if (sponsored && instruction.accounts.includes(0)) {
      return "assertion_names_fee_payer";
    }
  }
  return next === mine.length ? null : "instruction_changed";
}

const plural = (count: number) => `${count} instruction${count === 1 ? "" : "s"}`;

/** A program as the refusal sentence names it: the two a wallet is known to add by name, any other by its id. */
function programName(program: string): string {
  if (program === WALLET_ASSERTION_PROGRAM) return "Lighthouse";
  return program === ComputeBudgetProgram.programId.toBase58() ? "compute budget" : program;
}

/** Programs of the instructions in `after` that `before` does not account for, one entry per instruction. */
function programsOnlyIn(before: Transaction, after: Transaction): string[] {
  const remaining = before.instructions.map((instruction) => instruction.programId.toBase58());
  const extra: string[] = [];
  for (const instruction of after.instructions) {
    const program = instruction.programId.toBase58();
    const at = remaining.indexOf(program);
    if (at === -1) extra.push(programName(program));
    else remaining.splice(at, 1);
  }
  return extra;
}

/** In plain words, what the signer did to the message. Program ids and counts only: nothing secret. */
function describeChange(built: Transaction, signed: Transaction): string {
  if (built.recentBlockhash !== signed.recentBlockhash) return "it changed the recent blockhash";
  const added = signed.instructions.length - built.instructions.length;
  if (added > 0) {
    const programs = [...new Set(programsOnlyIn(built, signed))];
    return `it added ${plural(added)}${programs.length ? `, from programs ${programs.join(", ")}` : ""}`;
  }
  if (added < 0) {
    const programs = [...new Set(programsOnlyIn(signed, built))];
    return `it removed ${plural(-added)}${programs.length ? `, from programs ${programs.join(", ")}` : ""}`;
  }
  const at = signed.instructions.findIndex((instruction, index) => {
    const original = built.instructions[index];
    return (
      !instruction.programId.equals(original.programId) ||
      !instruction.data.equals(original.data) ||
      instruction.keys.length !== original.keys.length ||
      instruction.keys.some(
        (key, i) =>
          !key.pubkey.equals(original.keys[i].pubkey) ||
          key.isSigner !== original.keys[i].isSigner ||
          key.isWritable !== original.keys[i].isWritable,
      )
    );
  });
  return at === -1
    ? "it changed how the transaction's accounts are listed"
    : `it changed instruction ${at + 1}, which runs program ${programName(signed.instructions[at].programId.toBase58())}`;
}

/** Why a signed transaction is refused, in words for the trader, and which rule refused it. */
export type SignedRefusal = { reason: string; rule: WalletTxRule };

const refusal = (rule: WalletTxRule, reason: string): SignedRefusal => ({ reason, rule });

const NAMES_SPONSOR_DETAIL =
  "it added an assertion that names the fee sponsor's account, which the deposit service refuses";

/**
 * Why `signed` may not be sent for `built`, with the rule that refused it, or
 * null when it may: its message is `builtMessage` byte for byte or, when
 * `allowWalletAssertions`, keeps the policy of `brokenAssertionRule`; it has
 * a valid owner signature; and no signature beyond the owner's other than
 * ones `built` already carried.
 *
 * `builtMessage` is the message the caller serialized before handing `built`
 * to the signer, never re-read from `built` afterwards: a signer holding the
 * same object could have changed it. `signed` must be a different object.
 *
 * `allowWalletAssertions` is true only for a transaction sent to Solana
 * mainnet. The rollup has no assertion program, so there any change refuses.
 */
export function signedRefusal(
  built: Transaction,
  builtMessage: Uint8Array,
  signed: Transaction,
  owner: PublicKey,
  allowWalletAssertions: boolean,
  caps?: ComputeCaps,
): SignedRefusal | null {
  if (signed === built) {
    return refusal("same_object", "the signer returned the very transaction it was given");
  }
  if (!built.feePayer || !signed.feePayer?.equals(built.feePayer)) {
    return refusal("fee_payer", "your wallet changed the transaction (it changed the fee payer)");
  }
  let message: Uint8Array;
  try {
    message = signed.serializeMessage();
    if (!sameBytes(message, builtMessage)) {
      const broken = brokenAssertionRule(builtMessage, message, owner, caps);
      if (!allowWalletAssertions || broken) {
        const rule = broken ?? "unknown_program";
        const detail =
          allowWalletAssertions && rule === "assertion_names_fee_payer"
            ? NAMES_SPONSOR_DETAIL
            : describeChange(built, signed);
        return refusal(rule, `your wallet changed the transaction (${detail})`);
      }
    }
  } catch {
    return refusal("unparsable", "the signed transaction cannot be serialized");
  }
  const ownerEntry = signed.signatures.find((entry) => entry.publicKey.equals(owner));
  if (!ownerEntry?.signature) return refusal("owner_signature", "the owner's signature is missing");
  if (!nacl.sign.detached.verify(message, ownerEntry.signature, owner.toBytes())) {
    return refusal(
      "owner_signature",
      "the owner's signature does not verify over the built transaction",
    );
  }
  for (const entry of built.signatures) {
    if (!entry.signature) continue;
    const after = signed.signatures.find((each) => each.publicKey.equals(entry.publicKey));
    if (!after?.signature || !sameBytes(after.signature, entry.signature)) {
      return refusal(
        "other_signature",
        `your wallet removed or changed the signature already on the transaction from ${entry.publicKey.toBase58()}`,
      );
    }
  }
  for (const entry of signed.signatures) {
    if (!entry.signature || entry.publicKey.equals(owner)) continue;
    const before = built.signatures.find((each) => each.publicKey.equals(entry.publicKey));
    if (!before?.signature || !sameBytes(before.signature, entry.signature)) {
      return refusal(
        "other_signature",
        `your wallet added a signature from ${entry.publicKey.toBase58()} that was not expected`,
      );
    }
  }
  return null;
}

const addedBucket = (added: number): WalletTxAdded => {
  if (added < 0) return "removed";
  return added >= 4 ? "4_plus" : (String(added) as WalletTxAdded);
};

const limitBucket = (units: number): WalletTxLimit => {
  if (units <= 50_000) return "up_to_50k";
  if (units <= 100_000) return "50k_to_100k";
  if (units <= 200_000) return "100k_to_200k";
  return "over_200k";
};

const unitLimitIn = (transaction: Transaction): number | null => {
  for (const instruction of transaction.instructions) {
    const units = computeUnitLimitOf(instruction);
    if (units !== null) return units;
  }
  return null;
};

/** How `signed` differs from `builtMessage` as the analytics event's closed values (instructions added, assertion program present, compute unit limit), or null when either cannot be read. */
export function signedChangeShape(
  builtMessage: Uint8Array,
  signed: Transaction,
): { added: WalletTxAdded; lighthouse: WalletTxLighthouse; limit: WalletTxLimit } | null {
  try {
    const before = Transaction.populate(Message.from(builtMessage));
    const after = Transaction.populate(Message.from(signed.serializeMessage()));
    const now = unitLimitIn(after);
    return {
      added: addedBucket(after.instructions.length - before.instructions.length),
      lighthouse: after.instructions.some(
        (instruction) => instruction.programId.toBase58() === WALLET_ASSERTION_PROGRAM,
      )
        ? "yes"
        : "no",
      limit: now === null ? "none" : now === unitLimitIn(before) ? "unchanged" : limitBucket(now),
    };
  } catch {
    return null;
  }
}
