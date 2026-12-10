import "../bufferBigInt";
import {
  DELEGATION_PROGRAM_ID,
  EPHEMERAL_SPL_TOKEN_PROGRAM_ID,
  delegateSpl,
  deriveTransferQueue,
  withdrawSpl,
} from "@magicblock-labs/ephemeral-rollups-sdk";
import {
  ComputeBudgetProgram,
  Message,
  PACKET_DATA_SIZE,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import nacl from "tweetnacl";
import type { BuiltTransaction, RelayTerms } from "./payments";
import { base58Of } from "./send";
import { shuttleAddress } from "./shuttle";
import { ASSOCIATED_TOKEN_PROGRAM, TOKEN_PROGRAM, associatedTokenAddress } from "./tokenAccounts";

/** What a sponsored transfer was asked to be: the one transaction the service must hand back. */
export type SponsoredPlan =
  /** The wallet's tokens into the owner's own balance in the rollup. */
  | { kind: "deposit"; atoms: bigint }
  /**
   * The owner's balance in the rollup out to the wallet on Solana. With
   * `feeBalance` of `ephemeral` the relay fee comes out of the amount inside the
   * rollup, so the transaction carries no payment of it on Solana: the shuttle
   * withdrawal is the program's fee-taking form, which moves the pinned fee to
   * the pinned validator's transfer queue and withdraws the rest.
   */
  | { kind: "withdraw"; atoms: bigint; feeBalance?: "base" | "ephemeral" };

export interface SponsoredContext {
  owner: PublicKey;
  /** The pinned mint and validator. */
  mint: PublicKey;
  validator: PublicKey;
  relay: RelayTerms;
}

/** A transaction that passed every check, with the exact message those checks were made on. */
export interface VerifiedSponsored {
  transaction: Transaction;
  /** The message bytes judged; a signed result must carry exactly these. */
  message: Uint8Array;
  /** The sponsor's signature, which is the transaction's id. */
  signature: string;
  /** The blockhash in the message, which is what decides whether it can still land. */
  blockhash: string;
  /** The service's own last valid height. It is not in the message and is not trusted: it is a hint, never what decides that the transaction can no longer land. */
  lastValidBlockHeight: number;
  /** This transfer's shuttle account, derived from the shuttle number in the message. */
  shuttle: PublicKey;
}

/** The token program's own instruction number for a plain transfer. */
const TOKEN_TRANSFER = 3;
/** The ephemeral token program's setup-and-delegate shuttle, which a deposit carries, and its length with a validator. */
const SHUTTLE_SETUP = { discriminator: 24, length: 45 } as const;
/** The same program's withdrawal through a shuttle. */
const SHUTTLE_WITHDRAW = { discriminator: 26, length: 45 } as const;
/** The same withdrawal followed by a fee the program pays out of the rollup balance into the transfer queue. */
const SHUTTLE_WITHDRAW_WITH_FEE = { discriminator: 37, length: 53 } as const;
const SIGNATURE_BYTES = 64;

const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((byte, at) => byte === b[at]);

/** The token program's plain transfer of `atoms` out of a token account the owner is the authority of. */
export function relayFeeInstruction(
  source: PublicKey,
  destination: PublicKey,
  owner: PublicKey,
  atoms: bigint,
): TransactionInstruction {
  const data = Buffer.alloc(9);
  data[0] = TOKEN_TRANSFER;
  data.writeBigUInt64LE(atoms, 1);
  return new TransactionInstruction({
    programId: TOKEN_PROGRAM,
    keys: [
      { pubkey: source, isSigner: false, isWritable: true },
      { pubkey: destination, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: true, isWritable: false },
    ],
    data,
  });
}

/** The shuttle number the service drew, read from the one instruction that carries it. The shuttle's accounts are derived from it, so it is rebuilt, not trusted. */
function shuttleIdOf(
  instructions: TransactionInstruction[],
  shape: { discriminator: number; length: number },
): number | null {
  const carrying = instructions.filter(
    (instruction) =>
      instruction.programId.equals(EPHEMERAL_SPL_TOKEN_PROGRAM_ID) &&
      instruction.data.length === shape.length &&
      instruction.data[0] === shape.discriminator,
  );
  return carrying.length === 1 ? carrying[0].data.readUInt32LE(1) : null;
}

/** The ephemeral token program's account setup instructions, the only ones the service may leave out when the account they make already exists, with the associated token program's create-if-missing of the owner's own token account. */
const SETUP_INITIALIZE = 0;
const SETUP_DELEGATE = 4;
const CREATE_IDEMPOTENT = 1;

const isSetup = (instruction: TransactionInstruction) =>
  (instruction.programId.equals(EPHEMERAL_SPL_TOKEN_PROGRAM_ID) &&
    (instruction.data[0] === SETUP_INITIALIZE || instruction.data[0] === SETUP_DELEGATE)) ||
  (instruction.programId.equals(ASSOCIATED_TOKEN_PROGRAM) &&
    instruction.data.length === 1 &&
    instruction.data[0] === CREATE_IDEMPOTENT);

const isShuttleWithdraw = (instruction: TransactionInstruction) =>
  instruction.programId.equals(EPHEMERAL_SPL_TOKEN_PROGRAM_ID) &&
  instruction.data.length === SHUTTLE_WITHDRAW.length &&
  instruction.data[0] === SHUTTLE_WITHDRAW.discriminator;

/**
 * The SDK's shuttle withdrawal in the program's fee-taking form: the same
 * accounts and data, then the transfer queue of the pinned mint and validator,
 * which is where the program sends the fee, and the fee itself.
 */
function withRollupFee(
  withdraw: TransactionInstruction,
  mint: PublicKey,
  validator: PublicKey,
  feeAtoms: bigint,
): TransactionInstruction {
  const fee = Buffer.alloc(8);
  fee.writeBigUInt64LE(feeAtoms);
  const data = Buffer.concat([withdraw.data, fee]);
  data[0] = SHUTTLE_WITHDRAW_WITH_FEE.discriminator;
  const [queue] = deriveTransferQueue(mint, validator);
  return new TransactionInstruction({
    programId: withdraw.programId,
    keys: [...withdraw.keys, { pubkey: queue, isSigner: false, isWritable: false }],
    data,
  });
}

/** `body` and every form of it with some of its setup instructions left out, each a whole list to be matched exactly. */
function withSetupOmissions(body: TransactionInstruction[]): TransactionInstruction[][] {
  const setups = body.flatMap((instruction, at) => (isSetup(instruction) ? [at] : []));
  return Array.from({ length: 1 << setups.length }, (_, mask) => {
    const left = new Set(setups.filter((_, bit) => (mask >> bit) & 1));
    return body.filter((_, at) => !left.has(at));
  });
}

/**
 * Every transaction the plan can be, rebuilt from the pins, the owner and the
 * amount alone: the relay fee out of the wallet's token account, then the
 * SDK's delegation of the amount (a deposit) or shuttle withdrawal (a
 * withdrawal), the sponsor paying. The service may leave out an account setup
 * instruction whose account already exists, so each way of leaving out the
 * initialisation and the delegation of the owner's balance account is a
 * candidate of its own; nothing else may differ.
 */
async function expectedTransactions(
  context: SponsoredContext,
  plan: SponsoredPlan,
  shuttleId: number,
): Promise<TransactionInstruction[][]> {
  const { owner, mint, validator, relay } = context;
  const fee = relayFeeInstruction(
    associatedTokenAddress(owner, mint),
    relay.feeAccount,
    owner,
    relay.feeAtoms,
  );
  const body =
    plan.kind === "deposit"
      ? await delegateSpl(owner, mint, plan.atoms, {
          validator,
          payer: relay.sponsor,
          idempotent: true,
          private: false,
          shuttleId,
        })
      : await withdrawSpl(owner, mint, plan.atoms, {
          validator,
          payer: relay.sponsor,
          idempotent: true,
          initAtasIfMissing: plan.feeBalance === "ephemeral",
          shuttleId,
        });
  if (plan.kind === "withdraw" && plan.feeBalance === "ephemeral") {
    const feeInRollup = body.map((instruction) =>
      isShuttleWithdraw(instruction)
        ? withRollupFee(instruction, mint, validator, relay.feeAtoms)
        : instruction,
    );
    return withSetupOmissions(feeInRollup);
  }
  return withSetupOmissions(body).map((variant) => [fee, ...variant]);
}

const allowedPrograms = (): PublicKey[] => [
  TOKEN_PROGRAM,
  ASSOCIATED_TOKEN_PROGRAM,
  EPHEMERAL_SPL_TOKEN_PROGRAM_ID,
  DELEGATION_PROGRAM_ID,
  SystemProgram.programId,
  ComputeBudgetProgram.programId,
];

/** The first way `actual` is not `expected`, in words, or null when the two are the same instructions. */
function firstDifference(
  actual: TransactionInstruction[],
  expected: TransactionInstruction[],
): string | null {
  if (actual.length !== expected.length) {
    return `it has ${actual.length} instructions, not the ${expected.length} expected`;
  }
  const at = actual.findIndex((instruction, index) => {
    const want = expected[index];
    return (
      !instruction.programId.equals(want.programId) ||
      !sameBytes(instruction.data, want.data) ||
      instruction.keys.length !== want.keys.length ||
      instruction.keys.some((key, i) => !key.pubkey.equals(want.keys[i].pubkey))
    );
  });
  return at === -1 ? null : `instruction ${at + 1} is not the one expected`;
}

/**
 * Why what the wallet handed back is not the verified transaction, or null: the
 * message must be the judged one byte for byte (a wallet that adds an
 * instruction would also void the sponsor's signature), the sponsor's signature
 * must be the one it came with, and the owner's must verify over it.
 */
export function signedSponsoredRefusal(
  verified: VerifiedSponsored,
  signed: Transaction,
  owner: PublicKey,
  sponsor: PublicKey,
): string | null {
  let message: Uint8Array;
  try {
    message = signed.serializeMessage();
  } catch {
    return "the signed transaction cannot be read";
  }
  if (!sameBytes(message, verified.message)) {
    return "this wallet changed the transaction, which the fee service's signature does not allow, so it cannot be sent. Nothing moved. Try again or use another wallet";
  }
  const sponsorEntry = signed.signatures.find((entry) => entry.publicKey.equals(sponsor));
  if (!sponsorEntry?.signature || base58Of(sponsorEntry.signature) !== verified.signature) {
    return "the fee service's signature was removed or changed";
  }
  const ownerEntry = signed.signatures.find((entry) => entry.publicKey.equals(owner));
  if (
    !ownerEntry?.signature ||
    !nacl.sign.detached.verify(message, ownerEntry.signature, owner.toBytes())
  ) {
    return "the owner's signature is missing or does not verify";
  }
  if (signed.signatures.length !== 2) return "the transaction carries other signatures";
  return null;
}

/**
 * Whether the transaction the fee service built is the one `plan` means, and
 * nothing else, before the wallet is asked to sign it. The message is read
 * from the wire bytes themselves (never re-compiled), and must:
 * - be a legacy message bound for Solana, paid by exactly the pinned sponsor,
 *   with the sponsor and the owner as its only signers;
 * - carry the sponsor's valid signature over it;
 * - use only the token, associated token, ephemeral token, delegation, system
 *   and compute budget programs;
 * - name the pinned validator (and, when it names one, the pinned rollup
 *   endpoint);
 * - lead with the one transfer the owner authorises directly, exactly the
 *   relay fee to the pinned fee account out of the owner's own token account,
 *   or, for a withdrawal whose fee comes out of the rollup, take no payment on
 *   Solana and carry exactly the pinned fee to the pinned validator's transfer
 *   queue inside the withdrawal itself;
 * - and equal, byte for byte, the message this build makes from the pinned
 *   program inputs, the owner, the mint, the validator and the amount, with
 *   the service's blockhash and shuttle number (the shuttle's accounts are
 *   derived from that number), allowing only the service to leave out an
 *   account setup instruction (`withSetupOmissions`). Any other instruction,
 *   account, flag, amount, mint or validator, any approval, authority change
 *   or close, changes the bytes.
 * So the owner can lose no more than the amount and the relay fee, and only
 * to the places the pins and the SDK name.
 */
export async function sponsoredRefusal(
  context: SponsoredContext,
  built: BuiltTransaction,
  plan: SponsoredPlan,
): Promise<{ verified: VerifiedSponsored } | { refusal: string }> {
  const { owner, relay } = context;
  const refuse = (why: string) => ({ refusal: why });
  if (built.kind !== plan.kind) return refuse(`it is a ${built.kind}, not a ${plan.kind}`);
  if (built.version !== "legacy") return refuse("it is not a legacy transaction");
  if (built.sendTo !== "base") return refuse("it is not bound for Solana");
  if (built.validator !== context.validator.toBase58()) {
    return refuse("it names a rollup validator other than the pinned one");
  }
  if (built.sendRpcEndpoint !== undefined && built.sendRpcEndpoint !== relay.rollupRpcUrl) {
    return refuse("it names a rollup endpoint other than the pinned one");
  }
  if (!Number.isSafeInteger(built.lastValidBlockHeight) || built.lastValidBlockHeight <= 0) {
    return refuse("it has no valid last block height");
  }
  const raw = Buffer.from(built.transactionBase64, "base64");
  if (raw.length === 0 || raw.length > PACKET_DATA_SIZE) return refuse("its size is not valid");
  const count = raw[0];
  if (count !== 2 || raw.length <= 1 + count * SIGNATURE_BYTES) {
    return refuse("it does not have exactly two signature slots");
  }
  const messageBytes = new Uint8Array(raw.subarray(1 + count * SIGNATURE_BYTES));
  let message: Message;
  let transaction: Transaction;
  try {
    message = Message.from(messageBytes);
    transaction = Transaction.from(raw);
  } catch {
    return refuse("it cannot be decoded");
  }
  if (message.header.numRequiredSignatures !== 2) {
    return refuse("it asks for signatures other than the sponsor's and the owner's");
  }
  if (!message.accountKeys[0].equals(relay.sponsor)) {
    return refuse("the fee payer is not the sponsor");
  }
  if (!message.accountKeys[1].equals(owner)) return refuse("the owner is not its second signer");
  if (message.recentBlockhash !== built.recentBlockhash) {
    return refuse("its blockhash is not the one the service reported");
  }
  const sponsorSignature = raw.subarray(1, 1 + SIGNATURE_BYTES);
  if (
    sponsorSignature.every((byte) => byte === 0) ||
    !nacl.sign.detached.verify(messageBytes, sponsorSignature, relay.sponsor.toBytes())
  ) {
    return refuse("the sponsor's signature is missing or does not match the message");
  }
  const allowed = allowedPrograms();
  const foreign = transaction.instructions.find(
    (instruction) => !allowed.some((program) => program.equals(instruction.programId)),
  );
  if (foreign) {
    return refuse(`it runs program ${foreign.programId.toBase58()}, which is not allowed`);
  }
  if (plan.kind === "withdraw" && plan.feeBalance === "ephemeral") {
    const paysOnSolana = transaction.instructions.some(
      (instruction) =>
        instruction.programId.equals(TOKEN_PROGRAM) && instruction.data[0] === TOKEN_TRANSFER,
    );
    if (paysOnSolana) return refuse("it takes a payment on Solana, not the fee inside the rollup");
  } else {
    const lead = transaction.instructions[0];
    const feeWanted = relayFeeInstruction(
      associatedTokenAddress(owner, context.mint),
      relay.feeAccount,
      owner,
      relay.feeAtoms,
    );
    if (!lead || firstDifference([lead], [feeWanted]) !== null) {
      return refuse("it does not start with exactly the relay fee, paid to the pinned account");
    }
  }
  const shuttleId = shuttleIdOf(
    transaction.instructions,
    plan.kind === "deposit"
      ? SHUTTLE_SETUP
      : plan.feeBalance === "ephemeral"
        ? SHUTTLE_WITHDRAW_WITH_FEE
        : SHUTTLE_WITHDRAW,
  );
  if (shuttleId === null) return refuse("it names no single shuttle for the transfer");
  const candidates = await expectedTransactions(context, plan, shuttleId);
  const matching = candidates.find(
    (wanted) => firstDifference(transaction.instructions, wanted) === null,
  );
  if (!matching) {
    return refuse(
      firstDifference(transaction.instructions, candidates[0]) ?? "it is not the expected one",
    );
  }
  const rebuilt = new Transaction({
    feePayer: relay.sponsor,
    blockhash: built.recentBlockhash,
    lastValidBlockHeight: built.lastValidBlockHeight,
  })
    .add(...matching)
    .serializeMessage();
  if (!sameBytes(rebuilt, messageBytes)) {
    return refuse("its accounts or their flags are not those this app would build");
  }
  return {
    verified: {
      transaction,
      message: messageBytes,
      signature: base58Of(sponsorSignature),
      blockhash: built.recentBlockhash,
      lastValidBlockHeight: built.lastValidBlockHeight,
      shuttle: shuttleAddress(owner, context.mint, shuttleId),
    },
  };
}
