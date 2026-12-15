import "../bufferBigInt";
import { tokenText } from "./amount";
import { PAYMENT_MAY_LAND } from "./outcomeCopy";
import { associatedTokenAddress } from "./tokenAccounts";
import { PACKET_DATA_SIZE, Transaction, type PublicKey } from "@solana/web3.js";
import {
  DepositSponsorError,
  cosignedRefusal,
  declinedUnsigned,
  sponsorPinRefusal,
  termsRefusal,
  type DepositTerms,
} from "./depositSponsor";
import {
  depositKeyAccount,
  depositKeyBalance,
  fundSponsoredInstructions,
  returnSponsoredInstructions,
} from "./depositKey";
import {
  MAX_COMPUTE_UNITS,
  MICRO_LAMPORTS_PER_UNIT,
  SPONSORED_COMPUTE_UNITS,
  withComputeBudget,
} from "./computeBudget";
import { signableRefusal, type TransferShape } from "./guard";
import { privateKeyRefusal } from "./keyPrivacy";
import {
  POLL_MS,
  delegatedTo,
  keyHeldInRollup,
  recordAndBroadcast,
  refuse,
  sendSponsored,
  waiting,
  type Refused,
  type Stopped,
  type TransferEnv,
} from "./operation";
import type { RelayTerms } from "./payments";
import { SPONSORED_FINAL_MARGIN_BLOCKS } from "./send";
import type { OperationRecord, PendingFund } from "./journal";
import { freshBlockhash, pollUntil, readTokenBalance, simulation } from "./solanaRpc";

/** How long the key's token account is given to show the payment that funded it. */
const FUNDING_SHOWN_WITHIN_MS = 30_000;

const notAllowed = (why: string) =>
  refuse(
    "transaction-not-allowed",
    `The transaction is not one this app signs (${why}). Nothing was sent.`,
  );

/**
 * What a deposit of `atoms` takes out of the wallet's USDC: the amount, the
 * deposit fee, the relay fee of the key's own move, and, only when the key's
 * token account has to be made, the one-time account setup fee.
 */
export function sponsoredCost(
  env: TransferEnv,
  atoms: bigint,
  terms: DepositTerms,
  createAccount: boolean,
) {
  const relayFee = env.relay.feeAtoms;
  const sponsorFee = terms.feeAtoms;
  const rentFee = createAccount ? terms.rentFeeAtoms : 0n;
  return { relayFee, sponsorFee, rentFee, total: atoms + relayFee + sponsorFee + rentFee };
}

/** Whether the deposit key's token account does not exist on Solana yet, so the first deposit makes it. A read that fails is not an answer: it throws. */
export async function keyAccountMissing(
  solana: Pick<TransferEnv["solana"], "getAccountInfo">,
  key: PublicKey,
  mint: PublicKey,
): Promise<boolean> {
  return (await solana.getAccountInfo(depositKeyAccount(key, mint), "confirmed")) === null;
}

/** The least a deposit may be: what the gasless service moves, and what the deposit service asks the wallet to pay the key (relay fee included). */
export function minimumDepositAtoms(relay: RelayTerms, terms: DepositTerms): bigint {
  const forService = terms.minAtoms > relay.feeAtoms ? terms.minAtoms - relay.feeAtoms : 0n;
  return forService > relay.minAtoms ? forService : relay.minAtoms;
}

/** The deposit service's terms, matched against the pins: a build with no sponsor pinned, a service naming another sponsor or asking too much, or one that cannot be reached, starts nothing. */
export async function loadDepositTerms(env: TransferEnv): Promise<Refused | DepositTerms> {
  const unpinned = sponsorPinRefusal(env.sponsorPin);
  if (unpinned) return refuse("sponsor-unavailable", unpinned);
  let terms: DepositTerms;
  try {
    terms = await env.depositSponsor.terms();
  } catch (error) {
    if (error instanceof DepositSponsorError) return refuse("sponsor-unavailable", error.message);
    throw error;
  }
  const mismatch = termsRefusal(env.sponsorPin, terms);
  return mismatch ? refuse("sponsor-unavailable", mismatch) : terms;
}

/**
 * The compute budget a transaction of the sponsor's is built with, and the
 * `caps` a wallet may change its values to: what the service's terms allow
 * (the limit never past Solana's own maximum), so what a change can cost the
 * sponsor stays within its terms.
 */
function budgetFor(terms: DepositTerms) {
  const maxUnits = Math.min(terms.maxComputeUnits, MAX_COMPUTE_UNITS);
  return {
    caps: { maxUnits, maxMicroLamports: terms.maxMicroLamportsPerCu },
    units: Math.min(SPONSORED_COMPUTE_UNITS, maxUnits),
    microLamports: Math.min(MICRO_LAMPORTS_PER_UNIT, terms.maxMicroLamportsPerCu),
  };
}

const sponsorRefusal = (error: unknown): Refused => {
  if (error instanceof DepositSponsorError) return refuse("sponsor-unavailable", error.message);
  throw error;
};

/**
 * The stop after the payment was handed to the deposit service and no usable
 * answer came back. The service holds the missing signature, so it may still
 * send the payment: nothing more is sent from here, a new deposit is blocked by
 * the open record, and the record is judged by the chain until the payment can
 * no longer land.
 */
const unanswered = (id: string, why: string): Stopped =>
  waiting(id, `${why.replace(/ Nothing was sent\.$/, "")} ${PAYMENT_MAY_LAND}`);

/**
 * Step 1, the wallet's one signature: a plain Solana transaction nobody has
 * signed, which pays the deposit key the amount and the relay fee of its own
 * move and pays the sponsor its fee. The owner signs it first; the deposit
 * service adds the sponsor's signature as fee payer and hands it back without
 * sending it. What comes back is sent only if it is exactly the transaction the
 * wallet signed with both signatures valid, and it is written to the journal
 * under its first signature (the sponsor's) before it is sent. The deposit key's
 * rollup balance before the payment is journaled with it, so a later run can
 * tell whether the key's move landed.
 */
export async function beginSponsoredDeposit(
  env: TransferEnv,
  begin: {
    id: string;
    atoms: bigint;
    terms: DepositTerms;
    wallet: bigint;
    /** Whether the key's token account is made by this payment, which then also pays the account setup fee. */
    createAccount: boolean;
  },
): Promise<Refused | Stopped | { signature: string; broadcastError: string | null }> {
  const { id, atoms, terms, wallet, createAccount } = begin;
  const key = env.depositKey.publicKey;
  if (key.equals(env.owner) || key.equals(terms.sponsor) || env.owner.equals(terms.sponsor)) {
    return notAllowed("the owner, the deposit key and the sponsor are not three different keys");
  }
  const privateKey = await privateKeyRefusal(env);
  if (privateKey) return privateKey;
  const delegated = await delegatedTo(env, depositKeyBalance(key, env.mint));
  if (delegated && !delegated.equals(env.validator)) {
    return refuse(
      "delegated-elsewhere",
      `The deposit key's balance is delegated to ${delegated.toBase58()}, not to this rollup (${env.validator.toBase58()}). Nothing was sent.`,
    );
  }
  const rollupBefore = await keyHeldInRollup(env);
  if (rollupBefore === null) {
    return refuse(
      "rollup-unreadable",
      "The deposit key's balance is delegated but the rollup does not show it, so the move cannot be checked later. Nothing was sent.",
    );
  }
  const cost = sponsoredCost(env, atoms, terms, createAccount);
  const sponsorPaid = cost.sponsorFee + cost.rentFee;
  const startSlot = await env.solana.getSlot("finalized");
  const { blockhash, lastValidBlockHeight } = await freshBlockhash(env.solana);
  const { units, caps, microLamports } = budgetFor(terms);
  const shape: TransferShape = {
    kind: "sponsored-fund",
    atoms,
    relayFeeAtoms: cost.relayFee,
    sponsorFeeAtoms: sponsorPaid,
    createAccount,
    key,
    sponsor: terms.sponsor,
    decimals: env.decimals,
    units,
    caps,
    microLamports,
  };
  const transaction = new Transaction({
    feePayer: terms.sponsor,
    blockhash,
    lastValidBlockHeight,
  }).add(
    ...withComputeBudget(
      fundSponsoredInstructions({
        owner: env.owner,
        key,
        sponsor: terms.sponsor,
        mint: env.mint,
        decimals: env.decimals,
        atoms,
        relayFeeAtoms: cost.relayFee,
        sponsorFeeAtoms: sponsorPaid,
        createAccount,
      }),
      units,
      microLamports,
    ),
  );
  const unsafe = await signableRefusal(
    { pins: env.pins, owner: env.owner, token: env.exchange.token },
    transaction,
    shape,
  );
  if (unsafe) return notAllowed(unsafe);
  try {
    const simulated = await simulation(env.solana, transaction);
    if (simulated.error !== null) {
      return refuse(
        "simulation-failed",
        `Solana would refuse the transaction with ${simulated.error}. Nothing was sent.`,
      );
    }
  } catch (error) {
    return refuse(
      "simulation-unavailable",
      `Solana could not be asked to simulate the transaction (${(error as Error).message.split("\n")[0]}), so it is not sent. Nothing was sent.`,
    );
  }
  const walletSigned = await env.signChecked(transaction, shape, "solana:mainnet");
  const signedMessage = Buffer.from(walletSigned.serializeMessage());
  walletSigned.partialSign(env.depositKey);
  if (!signedMessage.equals(Buffer.from(walletSigned.serializeMessage()))) {
    return notAllowed("adding the deposit key's signature changed the transaction");
  }
  let posted: string;
  try {
    posted = Buffer.from(
      walletSigned.serialize({ requireAllSignatures: false, verifySignatures: false }),
    ).toString("base64");
  } catch (error) {
    if (!(error instanceof Error) || !error.message.startsWith("Transaction too large")) {
      throw error;
    }
    return refuse(
      "transaction-not-allowed",
      `Your wallet added instructions that make the transaction larger than the ${PACKET_DATA_SIZE} bytes Solana allows. Nothing was sent.`,
    );
  }
  await env.journal.record(env.owner.toBase58(), {
    id,
    kind: "deposit",
    atoms: atoms.toString(),
    step: "deposit",
    rollupBefore: rollupBefore.toString(),
    depositKey: key.toBase58(),
    pendingFund: {
      message: Buffer.from(walletSigned.serializeMessage()).toString("base64"),
      blockhash,
      lastValidBlockHeight,
      startSlot,
    },
    sends: [],
  });
  let answer: string;
  try {
    answer = await env.depositSponsor.sponsor(env.owner, posted);
  } catch (error) {
    if (!(error instanceof DepositSponsorError)) throw error;
    if (!declinedUnsigned(error)) return unanswered(id, error.message);
    await env.journal.finish(env.owner.toBase58(), id);
    return {
      ...refuse("sponsor-unavailable", error.message),
      ...(error.refusal ? { sponsorRefusal: error.refusal } : {}),
    };
  }
  let returned: Transaction;
  try {
    returned = Transaction.from(Buffer.from(answer, "base64"));
  } catch {
    return unanswered(id, "The deposit service's answer could not be read.");
  }
  const tampered = cosignedRefusal(walletSigned, returned, [env.owner, key], terms.sponsor);
  if (tampered) {
    return unanswered(id, "The deposit service's answer was not the payment you approved.");
  }
  const sent = await recordAndBroadcast(
    env,
    {
      id,
      kind: "deposit",
      step: "deposit",
      atoms,
      rollupBefore,
      leg: "sponsor-fund",
      before: wallet,
      moved: atoms,
    },
    returned.serialize(),
    lastValidBlockHeight,
    { blockhash },
  );
  return sent;
}

/** How long after the first complete scan that found nothing the second one may begin: a node whose index lags would show the same gap again straight away. */
const RESCAN_AFTER_MS = 60_000;
const HISTORY_PAGE = 100;
/** How many pages of the key's history one check reads; the rest is read by the next checks, from where this one stopped. */
const HISTORY_PAGES_PER_CHECK = 3;

type FundSearch =
  /** The payment is on chain under this signature. */
  | { state: "found"; signature: string }
  /** Every signature from the newest back to the slot the payment could first land in was read in full, and none is the payment. */
  | { state: "absent" }
  /** The page budget of this check ran out before the history did; the next check goes on. */
  | { state: "more" }
  /** A transaction could not be read, so nothing can be said about the history behind it. */
  | { state: "unresolved" };

/**
 * Looks for the transaction on chain whose message is the wallet-signed one in
 * `pending`, among those that touched the deposit key's token account, which
 * the payment always does. The history is walked newest first and is bounded
 * by slot, not by a page count: it stops at the first signature older than the
 * slot the payment could first land in, so traffic piled onto the account
 * lengthens the search but cannot hide the payment from it. Absence is only
 * concluded when every signature in that range was read in full, so one whose
 * transaction cannot be read leaves the whole search unresolved, never empty.
 * With `resumable` (only once the payment can no longer land, when the range no
 * longer grows) the place reached is written to the journal after each page
 * and the next check goes on from there.
 */
async function findFundOnChain(
  env: TransferEnv,
  record: OperationRecord,
  pending: PendingFund,
  resumable: boolean,
): Promise<FundSearch> {
  const account = depositKeyAccount(env.depositKey.publicKey, env.mint);
  const owner = env.owner.toBase58();
  let before = resumable ? pending.cursor : undefined;
  let cursorInUse = before !== undefined;
  for (let page = 0; page < HISTORY_PAGES_PER_CHECK; page += 1) {
    let read: Awaited<ReturnType<typeof env.solana.getSignaturesForAddress>> | null;
    try {
      read = await env.solana.getSignaturesForAddress(
        account,
        { limit: HISTORY_PAGE, ...(before ? { before } : {}) },
        "finalized",
      );
    } catch (error) {
      if (!cursorInUse) throw error;
      read = null;
    }
    if (cursorInUse) {
      cursorInUse = false;
      if (read === null || read.length === 0) {
        const misses = (pending.cursorMisses ?? 0) + 1;
        if (misses < 2) {
          await env.journal.patchPendingFund(owner, record.id, { cursorMisses: misses });
          return { state: "unresolved" };
        }
        await env.journal.patchPendingFund(owner, record.id, {
          cursor: undefined,
          cursorMisses: undefined,
        });
        before = undefined;
        continue;
      }
      if (pending.cursorMisses) {
        await env.journal.patchPendingFund(owner, record.id, { cursorMisses: undefined });
      }
    }
    const signatures = read as NonNullable<typeof read>;
    let lastRead: string | undefined;
    const remember = async () => {
      if (resumable && lastRead) {
        await env.journal.patchPendingFund(owner, record.id, { cursor: lastRead });
      }
    };
    for (const entry of signatures) {
      if (entry.slot < pending.startSlot) return { state: "absent" };
      if (!entry.err) {
        const found = await env.solana.getTransaction(entry.signature, {
          commitment: "finalized",
          maxSupportedTransactionVersion: 1,
        });
        if (!found) {
          await remember();
          return { state: "unresolved" };
        }
        if (!found.meta?.err) {
          const message = Buffer.from(found.transaction.message.serialize()).toString("base64");
          if (message === pending.message) return { state: "found", signature: entry.signature };
        }
      }
      lastRead = entry.signature;
    }
    await remember();
    if (signatures.length < HISTORY_PAGE) return { state: "absent" };
    before = lastRead;
  }
  return { state: "more" };
}

/**
 * Settles a sponsored deposit whose wallet-signed payment was handed to the
 * deposit service and never came back as a send on record. The service held its
 * missing signature, so the payment may have been sent without the terminal's
 * knowledge. It is looked for on chain by its message bytes: found, it is
 * written to the journal as the funding send under its real signature and the
 * deposit goes on from there; not found, it is waited for until its blockhash
 * can no longer be used and the finalized chain is well past it, and only then
 * closed as never sent. A history that cannot be read is never taken as empty.
 */
export async function reconcilePendingFund(
  env: TransferEnv,
  record: OperationRecord,
): Promise<"adopted" | Refused | Stopped> {
  const pending = record.pendingFund;
  if (!pending) return "adopted";
  const { id } = record;
  const owner = env.owner.toBase58();
  const checkedAgain =
    "It is checked again when you come back, and nothing is sent twice. Do not deposit again.";
  try {
    const valid = (
      await env.solana.isBlockhashValid(pending.blockhash, { commitment: "confirmed" })
    ).value;
    const finalized = await env.solana.getBlockHeight("finalized");
    const expired =
      !valid && finalized > pending.lastValidBlockHeight + SPONSORED_FINAL_MARGIN_BLOCKS;
    const now = env.clock.now();
    if (
      expired &&
      pending.absentSince !== undefined &&
      now - pending.absentSince < RESCAN_AFTER_MS
    ) {
      return waiting(
        id,
        `The first full look at the chain found no payment to the deposit key. It is looked at once more after a minute before it is closed as never sent. ${checkedAgain}`,
      );
    }
    const search = await findFundOnChain(env, record, pending, expired);
    if (search.state === "unresolved" || search.state === "more") {
      return waiting(
        id,
        `The payment to the deposit key could not be looked up far enough yet to tell whether it was sent. ${checkedAgain}`,
      );
    }
    if (search.state === "found") {
      const found = search.signature;
      await env.journal.record(owner, {
        id,
        kind: "deposit",
        atoms: record.atoms,
        step: "deposit",
        sends: [
          {
            signature: found,
            lastValidBlockHeight: pending.lastValidBlockHeight,
            status: "confirmed",
            before: "0",
            moved: record.atoms,
            leg: "sponsor-fund",
            blockhash: pending.blockhash,
          },
        ],
      });
      await env.journal.clearPendingFund(owner, id);
      return "adopted";
    }
    if (!expired) {
      return waiting(
        id,
        `The deposit service gave no usable answer, so it is not known whether your payment to the deposit key was sent. It can still go through for a short while. ${checkedAgain}`,
      );
    }
    if (pending.absentSince === undefined) {
      await env.journal.patchPendingFund(owner, id, {
        absentSince: now,
        cursor: undefined,
        cursorMisses: undefined,
      });
      return waiting(
        id,
        `A full look at the chain found no payment to the deposit key. It is looked at once more after a minute before it is closed as never sent. ${checkedAgain}`,
      );
    }
    await env.journal.finish(owner, id);
    return refuse(
      "send-failed",
      "The payment to the deposit key was never sent and cannot be any more, so nothing moved. Try again.",
    );
  } catch {
    return waiting(
      id,
      `The network could not be read just now, so it is not known whether your payment to the deposit key was sent. ${checkedAgain}`,
    );
  }
}

/**
 * Step 2, which the deposit key signs alone, so the wallet is never asked: the
 * key's USDC goes into the rollup as its own balance through the gasless
 * service, which pays the network fees and takes its relay fee from the key's
 * token account. It is built fresh and sent only once the key's token account
 * shows the amount and the fee, and never while an earlier send of it may still
 * land (the caller has judged every earlier send first).
 */
export async function relayFromKey(
  env: TransferEnv,
  id: string,
  atoms: bigint,
): Promise<Refused | Stopped | { broadcastError: string | null }> {
  const key = env.depositKey.publicKey;
  const account = depositKeyAccount(key, env.mint);
  const needed = atoms + env.relay.feeAtoms;
  const held = await pollUntil(
    async () => {
      const balance = await readTokenBalance(env.solana, account);
      return balance !== null && balance >= needed ? balance : null;
    },
    env.clock,
    FUNDING_SHOWN_WITHIN_MS,
    POLL_MS,
  );
  if (held === null) {
    return waiting(
      id,
      `The payment to the deposit key landed, but its token account does not yet show ${needed} atoms. It is looked at again next time; nothing is sent again.`,
    );
  }
  const delegated = await delegatedTo(env, depositKeyBalance(key, env.mint));
  if (delegated && !delegated.equals(env.validator)) {
    return refuse(
      "delegated-elsewhere",
      `The deposit key's balance is delegated to ${delegated.toBase58()}, not to this rollup (${env.validator.toBase58()}). Nothing was sent.`,
    );
  }
  const sent = await sendSponsored(env, {
    id,
    kind: "deposit",
    step: "deposit",
    atoms,
    request: { kind: "deposit", atoms },
    leg: "key-relay",
    before: held,
    moved: atoms,
    by: env.depositKey,
  });
  return "status" in sent ? sent : { broadcastError: sent.broadcastError };
}

/**
 * The deposit key's payment of its whole USDC balance on Solana back to the
 * owner, ready to send: built here, signed by the key first, then handed to the
 * deposit service, which adds the sponsor's signature as fee payer and makes
 * the owner's token account when it is gone. Nothing is charged. What comes
 * back is sent only if it is the transaction the key signed with both
 * signatures valid, and the send is journaled under the sponsor's signature
 * before it goes out. The return is a record of its own, `returnId`.
 */
export async function sendSponsorReturn(
  env: TransferEnv,
  plan: { returnId: string; atoms: bigint; held: bigint },
): Promise<Refused | { signature: string; broadcastError: string | null }> {
  const terms = await loadDepositTerms(env);
  if ("status" in terms) return terms;
  const key = env.depositKey.publicKey;
  const createAccount =
    (await env.solana.getAccountInfo(associatedTokenAddress(env.owner, env.mint), "confirmed")) ===
    null;
  if (createAccount && plan.atoms <= terms.rentFeeAtoms) {
    return refuse(
      "key-short",
      `The deposit key holds ${tokenText(plan.atoms, env.decimals)} USDC, no more than the one-time ${tokenText(terms.rentFeeAtoms, env.decimals)} USDC fee for making your wallet's USDC account, so it cannot be sent back. Nothing was sent.`,
    );
  }
  const { blockhash, lastValidBlockHeight } = await freshBlockhash(env.solana);
  const { units, microLamports } = budgetFor(terms);
  const shape: TransferShape = {
    kind: "sponsored-return",
    atoms: plan.atoms,
    createAccount,
    rentFeeAtoms: terms.rentFeeAtoms,
    key,
    sponsor: terms.sponsor,
    decimals: env.decimals,
    units,
    microLamports,
  };
  const transaction = new Transaction({
    feePayer: terms.sponsor,
    blockhash,
    lastValidBlockHeight,
  }).add(
    ...withComputeBudget(
      returnSponsoredInstructions({
        owner: env.owner,
        key,
        sponsor: terms.sponsor,
        mint: env.mint,
        decimals: env.decimals,
        atoms: plan.atoms,
        createAccount,
        rentFeeAtoms: terms.rentFeeAtoms,
      }),
      units,
      microLamports,
    ),
  );
  const unsafe = await signableRefusal(
    { pins: env.pins, owner: env.owner, token: env.exchange.token },
    transaction,
    shape,
  );
  if (unsafe) return notAllowed(unsafe);
  try {
    const simulated = await simulation(env.solana, transaction);
    if (simulated.error !== null) {
      return refuse(
        "simulation-failed",
        `Solana would refuse the transaction with ${simulated.error}. Nothing was sent.`,
      );
    }
  } catch (error) {
    return refuse(
      "simulation-unavailable",
      `Solana could not be asked to simulate the transaction (${(error as Error).message.split("\n")[0]}), so it is not sent. Nothing was sent.`,
    );
  }
  transaction.partialSign(env.depositKey);
  let answer: string;
  try {
    answer = await env.depositSponsor.sponsorReturn(
      env.owner,
      key,
      Buffer.from(
        transaction.serialize({ requireAllSignatures: false, verifySignatures: false }),
      ).toString("base64"),
    );
  } catch (error) {
    return sponsorRefusal(error);
  }
  let returned: Transaction;
  try {
    returned = Transaction.from(Buffer.from(answer, "base64"));
  } catch {
    return notAllowed("the deposit service's answer cannot be read");
  }
  const tampered = cosignedRefusal(transaction, returned, [key], terms.sponsor);
  if (tampered) return notAllowed(tampered);
  return recordAndBroadcast(
    env,
    {
      id: plan.returnId,
      kind: "withdraw",
      step: "return",
      atoms: plan.atoms,
      leg: "sponsor-return",
      before: plan.held,
      moved: plan.atoms,
    },
    returned.serialize(),
    lastValidBlockHeight,
    { blockhash },
  );
}
