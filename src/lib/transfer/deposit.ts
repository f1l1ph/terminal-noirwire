import "../bufferBigInt";
import { deriveVault } from "@magicblock-labs/ephemeral-rollups-sdk";
import { isSponsored, isStaged, legSends, type OperationRecord } from "./journal";
import { keyShortfallLamports } from "./keyMoveCost";
import {
  ROUND_TRIP_LAMPORTS,
  POLL_MS,
  beginOperation,
  belowMinimum,
  delegatedTo,
  depositInstruction,
  depositKeyMissing,
  finishWhenFinalized,
  holdsRelayFee,
  holdsSol,
  intentRefusal,
  keyDepositInstruction,
  keyHeldInRollup,
  ownerHeldInRollup,
  walletSignsOnRollup,
  reconciled,
  recordOf,
  refuse,
  sendJournaled,
  sendSponsored,
  sentOnRollup,
  settledRollupSend,
  signedAndRecordedOnRollup,
  signedByDepositKey,
  signedWithDepositKey,
  underLock,
  waiting,
  walletAccount,
  withBroadcastError,
  type Intent,
  type Refused,
  type Stopped,
  type TransferEnv,
} from "./operation";
import {
  depositKeyAccount,
  depositKeyBalance,
  fundKeyInstructions,
  moveKeyInstructions,
} from "./depositKey";
import { PROGRAM_ERROR, UPGRADE_UNDER_WAY, WIRE_ERROR_OFFSET } from "../rollup/refusals";
import { errorCode, pollUntil, readTokenBalance, type SolanaRpc } from "./solanaRpc";
import { firstDepositNeeds } from "./amount";
import { shuttleClosed } from "./shuttle";
import { PublicKey } from "@solana/web3.js";
import { solText } from "./outcomeCopy";
import { tokenAtoms } from "./verdicts";

const CUSTODY_CAP_REACHED = 6150;
const ACCOUNT_MISSING = 6114;
const SEAT_TABLE_FULL = 6013;
const SEAT_DEPOSIT_TOO_SMALL = 6156;
const LAYOUT_NOT_ACTIVE = WIRE_ERROR_OFFSET + PROGRAM_ERROR.layoutNotActive;
const DELEGATION_SHOWN_WITHIN_MS = 60_000;
/** How a gasless deposit begins when the balance arrived in the rollup but its shuttle was never seen to close: a person must look. */
const SETTLEMENT_UNVERIFIED =
  "The deposit's USDC reached the rollup, but its transfer was never seen to finish, so it needs a manual check.";
const FUNDING_SHOWN_WITHIN_MS = 30_000;

export type DepositOutcome =
  | Stopped
  | {
      status: "done";
      id: string;
      atoms: bigint;
      /** The deposit is in the seat; the caller refreshes its view. */
      next: "syncView";
    }
  | {
      /** The move into the rollup landed and the deposit was refused: the tokens sit in the deposit key's rollup balance, from where "Put it in my account" credits them. */
      status: "stranded";
      id: string;
      message: string;
      /** Whether the record stays on the list because the move into the rollup is not final yet; then "Try the deposit again" is the button, else "Put it in my account". */
      recordKept: boolean;
    };

export interface DepositInput {
  /** What the owner typed, in whole tokens. */
  amount: string;
  /** The operator's `landed:<signature>` for a Solana send seen as processed and since missing. A rollup send has no answer: it is judged from the rollup. */
  answer?: string;
  /** Whether this is a new transfer or the carrying on of a shown record; checked inside the lock. */
  intent?: Intent;
}

/**
 * Whether the deposit may start, checked before any signature is asked for:
 * the account is open, the exchange is not paused, a first deposit meets the
 * exchange's minimum for opening the trading account, and the wallet holds
 * what the route needs: for a gasless deposit, the amount reaches the least
 * the fee service moves and the wallet holds the tokens and the relay fee on
 * top; for a deposit through the deposit key, the tokens and the SOL for the
 * steps. The seat minimum is checked only when it is set
 * and the amount is below it, and then only after the exchange confirms the
 * account holds no seat: a seat given back leaves the view recording it, so a
 * small deposit staged on the strength of that record could be refused after
 * the wallet's funds had moved to the browser key.
 */
async function depositRefusal(
  env: TransferEnv,
  atoms: bigint,
): Promise<Refused | { wallet: bigint }> {
  const gasless = walletSignsOnRollup(env);
  const small = gasless ? belowMinimum(env, atoms) : null;
  if (small) return small;
  if (!(await env.exchange.accountOpen())) {
    return refuse(
      "account-not-open",
      "This wallet has no open account on the exchange. Nothing was sent.",
    );
  }
  const exchange = await env.exchange.read();
  if (exchange.paused) {
    return refuse(
      "exchange-paused",
      "The exchange is paused, so it takes no deposit. Nothing was sent.",
    );
  }
  if (exchange.minSeatDeposit > 0n && atoms < exchange.minSeatDeposit) {
    const seated = await env.exchange.confirmSeat();
    const { minSeatDeposit } = await env.exchange.read();
    if (!seated && atoms < minSeatDeposit) {
      return refuse(
        "below-seat-minimum",
        `${firstDepositNeeds(minSeatDeposit, env.decimals)}. Nothing was sent.`,
      );
    }
  }
  if (gasless) return holdsRelayFee(env, atoms);
  const wallet = await readTokenBalance(env.solana, walletAccount(env));
  if (wallet === null || wallet < atoms) {
    return refuse(
      "insufficient-usdc",
      `The wallet holds ${wallet ?? 0n} atoms, fewer than the ${atoms} to deposit. Nothing was sent.`,
    );
  }
  const short = await holdsSol(env, ROUND_TRIP_LAMPORTS);
  return short ?? { wallet };
}

/**
 * Step 1 of a deposit through the deposit key, the one signature the wallet
 * gives: a single Solana transaction in which the owner alone pays `atoms`
 * into the deposit key's token account and sends the key the SOL its own move
 * will need. Used only where the wallet signs nothing on the rollup (a
 * deployment that takes the owner's consent as a signed message), since the
 * key can then credit the seat itself. The key's rollup balance before the
 * move is journaled with the send, so a later run can tell whether the move
 * landed.
 */
async function fundDepositKey(
  env: TransferEnv,
  id: string,
  atoms: bigint,
  wallet: bigint,
): Promise<Refused | { broadcastError: string | null }> {
  const key = env.depositKey.publicKey;
  const { first, vaultMissing } = await moveCircumstances(env);
  const rollupBefore = first ? 0n : await keyHeldInRollup(env);
  if (rollupBefore === null) {
    return refuse(
      "rollup-unreadable",
      "The deposit key's balance is delegated but the rollup does not show it, so the move cannot be checked later. Nothing was sent.",
    );
  }
  const lamports = await keyShortfallLamports(env.solana, key, {
    first,
    vaultMissing,
    sealed: env.sealed,
  });
  const sent = await sendJournaled(env, {
    id,
    kind: "deposit",
    step: "deposit",
    atoms,
    rollupBefore,
    instructions: fundKeyInstructions({
      owner: env.owner,
      key,
      mint: env.mint,
      decimals: env.decimals,
      atoms,
      lamports,
    }),
    shape: { kind: "key-fund", atoms, key, decimals: env.decimals, lamports },
    leg: "fund",
    before: wallet,
    moved: atoms,
  });
  return "status" in sent ? sent : { broadcastError: sent.broadcastError };
}

/**
 * Step 1, the wallet's first signature: the tokens move into the owner's own
 * balance in the rollup in one gasless Solana transaction the fee service
 * built and pays for, the relay fee taken from the wallet's USDC. The owner's
 * rollup balance before the move is journaled with the send, so a later run can
 * tell whether the move landed.
 */
async function moveIntoOwnerRollup(
  env: TransferEnv,
  id: string,
  atoms: bigint,
  wallet: bigint,
): Promise<Refused | { broadcastError: string | null }> {
  const delegated = await delegatedTo(env);
  if (delegated && !delegated.equals(env.validator)) {
    return refuse(
      "delegated-elsewhere",
      `The owner's balance is delegated to ${delegated.toBase58()}, not to this rollup (${env.validator.toBase58()}). Nothing was sent.`,
    );
  }
  const rollupBefore = await ownerHeldInRollup(env);
  if (rollupBefore === null) {
    return refuse(
      "rollup-unreadable",
      "The owner's balance is delegated but the rollup does not show it, so the move cannot be checked later. Nothing was sent.",
    );
  }
  const sent = await sendSponsored(env, {
    id,
    kind: "deposit",
    step: "deposit",
    atoms,
    rollupBefore,
    request: { kind: "deposit", atoms },
    leg: "sponsored",
    before: wallet,
    moved: atoms,
  });
  return "status" in sent ? sent : { broadcastError: sent.broadcastError };
}

/** What decides the accounts the key's move creates, read now: whether the key has no balance account yet and whether the mint has no escrow. */
async function moveCircumstances(env: TransferEnv) {
  const first = !(await env.solana.getAccountInfo(
    depositKeyBalance(env.depositKey.publicKey, env.mint),
    "confirmed",
  ));
  const vaultMissing = !(await env.solana.getAccountInfo(deriveVault(env.mint)[0], "confirmed"));
  return { first, vaultMissing };
}

/**
 * Step 2, which the deposit key signs and pays for alone, so the wallet is not
 * asked: the key's `atoms` go into the rollup as its own balance. It is built
 * fresh from what the chain shows now and sent only once the key's token
 * account shows the tokens, and never while an earlier send of it may still
 * land.
 */
async function moveFromDepositKey(
  env: TransferEnv,
  id: string,
  atoms: bigint,
): Promise<Refused | Stopped | { broadcastError: string | null }> {
  const key = env.depositKey.publicKey;
  const account = depositKeyAccount(key, env.mint);
  const held = await pollUntil(
    async () => {
      const balance = await readTokenBalance(env.solana, account);
      return balance !== null && balance >= atoms ? balance : null;
    },
    env.clock,
    FUNDING_SHOWN_WITHIN_MS,
    POLL_MS,
  );
  if (held === null) {
    return waiting(
      id,
      `The payment to the deposit key landed, but its token account does not yet show ${atoms} atoms. It is looked at again next time; nothing is sent again.`,
    );
  }
  const { first, vaultMissing } = await moveCircumstances(env);
  const sent = await sendJournaled(env, {
    id,
    kind: "deposit",
    step: "deposit",
    atoms,
    instructions: await moveKeyInstructions({
      key,
      mint: env.mint,
      validator: env.validator,
      atoms,
      sealed: env.sealed,
      first,
      vaultMissing,
    }),
    shape: { kind: "key-move", atoms, sealed: env.sealed, key },
    leg: "move",
    before: held,
    moved: atoms,
  });
  if ("status" in sent) {
    return sent.reason === "simulation-failed"
      ? ((await keyNeedsSol(env, { first, vaultMissing })) ?? sent)
      : sent;
  }
  return { broadcastError: sent.broadcastError };
}

/**
 * The refusal for a move the network would not accept because the deposit key
 * holds less SOL than the move costs (it is sized once, when the wallet funds
 * the key, and never topped up): the USDC stays in the key, and returning it
 * is the way out. Null when the key holds enough, so the simulation's own
 * refusal stands.
 */
async function keyNeedsSol(
  env: TransferEnv,
  parts: { first: boolean; vaultMissing: boolean },
): Promise<Refused | null> {
  const key = env.depositKey.publicKey;
  const missing = await keyShortfallLamports(env.solana, key, { ...parts, sealed: env.sealed });
  if (missing <= 0) return null;
  return refuse(
    "key-needs-sol",
    `The deposit key needs about ${solText(missing)} more SOL for network fees and rent before it can move your USDC into the rollup. Your USDC is safe in the deposit key. Press Return to wallet under transfers that need attention to send it back. Nothing was sent.`,
  );
}

/**
 * Judges the single transaction an earlier version of the app sent, in which
 * the wallet paid the key and the key moved the tokens into the rollup at once.
 * Null once it landed, else the stop to show.
 */
async function combinedMoveStop(
  env: TransferEnv,
  record: OperationRecord,
  answer: string | undefined,
): Promise<DepositOutcome | null> {
  const judged = await reconciled(env, record.id, record.sends, answer);
  if ("status" in judged) return judged;
  if (!judged.landed && record.sends.length > 0) {
    await env.journal.finish(env.owner.toBase58(), record.id);
    return refuse(
      "send-failed",
      "The move into the rollup did not land and cannot any more, so nothing moved. Try again.",
    );
  }
  return null;
}

/**
 * Judges the two steps of a deposit through the deposit key and sends the move
 * when the funding landed and no move is on record or every move on record can
 * no longer land. Null once the move landed, else the stop to show. The funding
 * is never sent again.
 */
async function stagedMoveStop(
  env: TransferEnv,
  record: OperationRecord,
  atoms: bigint,
  answer: string | undefined,
): Promise<DepositOutcome | null> {
  const { id } = record;
  const funded = await reconciled(env, id, legSends(record, "fund"), answer);
  if ("status" in funded) return funded;
  const moves = legSends(record, "move");
  if (!funded.landed) {
    if (moves.length > 0) {
      return waiting(
        id,
        "The payment to the deposit key did not land, yet a move from it is on record. Nothing is sent again; contact support with the transfer id.",
      );
    }
    await env.journal.finish(env.owner.toBase58(), id);
    return refuse(
      "send-failed",
      "The payment to the deposit key did not land and cannot any more, so nothing moved. Try again.",
    );
  }
  const stop = await keyMoveStop(env, record, atoms, answer);
  return stop?.status === "refused" ? { ...stop, inKey: true } : stop;
}

/**
 * The move half of `stagedMoveStop`, once the wallet's payment to the key
 * landed: judges every move on record and sends a fresh one when none landed
 * and none may still land. Null once the move landed, else the stop to show.
 */
async function keyMoveStop(
  env: TransferEnv,
  record: OperationRecord,
  atoms: bigint,
  answer: string | undefined,
): Promise<DepositOutcome | null> {
  const { id } = record;
  const moves = legSends(record, "move");
  const moved = await reconciled(env, id, moves, answer);
  if ("status" in moved) return moved;
  if (moved.landed) return null;
  const sent = await moveFromDepositKey(env, id, atoms);
  if ("status" in sent) return sent;
  const after = await reconciled(env, id, legSends(await recordOf(env, id), "move"), answer);
  if ("status" in after) {
    return after.status === "waiting"
      ? { ...after, message: withBroadcastError(after.message, sent.broadcastError) }
      : after;
  }
  return after.landed
    ? null
    : refuse(
        "send-failed",
        "The move into the rollup did not land and cannot any more. Your USDC is safe in the deposit key. Try the deposit again, or return it to your wallet, under transfers that need attention.",
      );
}

/**
 * Carries the deposit on from whatever the journal shows: the wallet's funding
 * of the deposit key and the key's move into the rollup judged (a record of the
 * earlier single-transaction version by its one send), the deposit key's
 * rollup balance awaited, then the last step, which the key signs and pays for
 * itself, so the wallet is not asked again.
 */
async function carryOn(
  env: TransferEnv,
  id: string,
  atoms: bigint,
  answer: string | undefined,
): Promise<DepositOutcome> {
  const record = await recordOf(env, id);
  if (isSponsored(record)) return carryOnSponsored(env, record, atoms, answer);
  if (record.depositKey === undefined) {
    return refuse(
      "legacy-deposit",
      "This deposit was begun by an earlier version of the app, which put the tokens in your own rollup balance. Return them to your wallet under transfers that need attention, then deposit again. Nothing was sent.",
    );
  }
  if (record.depositKey !== env.depositKey.publicKey.toBase58()) return depositKeyMissing(id);
  const stop = isStaged(record)
    ? await stagedMoveStop(env, record, atoms, answer)
    : await combinedMoveStop(env, record, answer);
  if (stop) return stop;
  if (record.rollupBefore === undefined) {
    throw new Error(
      `Operation ${id} has no rollup balance on record, so the move cannot be judged`,
    );
  }
  const keyRollup = await env.depositRollup();
  const account = depositKeyAccount(env.depositKey.publicKey, env.mint);
  const expected = BigInt(record.rollupBefore) + atoms;
  if (!record.seat) {
    const shown = await pollUntil(
      async () => {
        const held = await readTokenBalance(keyRollup, account);
        return held !== null && held >= expected ? held : null;
      },
      env.clock,
      DELEGATION_SHOWN_WITHIN_MS,
      POLL_MS,
    );
    if (shown === null) {
      return waiting(
        id,
        `The move landed on Solana; the rollup does not yet show ${expected} atoms.`,
      );
    }
  }

  const settled = await settledRollupSend(env, id, record.seat);
  if (settled === "landed") {
    await finishWhenFinalized(env, id);
    return { status: "done", id, atoms, next: "syncView" };
  }
  if (typeof settled === "object" && "failed" in settled) return strand(env, id, settled.failed);
  if (settled !== "none") return settled;

  const held = await readTokenBalance(keyRollup, account);
  if (held === null) return waiting(id, "The rollup does not show the deposit key's balance yet.");
  const shape = { kind: "key-deposit", atoms, key: env.depositKey.publicKey } as const;
  const sent = await signedByDepositKey(env, id, [keyDepositInstruction(env, atoms)], shape, held);
  if ("status" in sent) return sent;
  return sendAndSettle(env, id, atoms, sent, keyRollup);
}

/**
 * Carries a gasless deposit on from whatever the journal shows: the move into
 * the owner's rollup balance judged, that balance awaited, then the last step,
 * which the owner signs on the rollup, where it costs nothing. The move is
 * never sent again.
 */
async function carryOnSponsored(
  env: TransferEnv,
  record: OperationRecord,
  atoms: bigint,
  answer: string | undefined,
): Promise<DepositOutcome> {
  const { id } = record;
  const owner = env.owner.toBase58();
  const judged = await reconciled(env, id, record.sends, answer);
  if ("status" in judged) return judged;
  if (!judged.landed) {
    await env.journal.finish(owner, id);
    return refuse(
      "send-failed",
      "The move into the rollup did not land and cannot any more, so nothing moved. Try again.",
    );
  }
  if (record.rollupBefore === undefined) {
    throw new Error(
      `Operation ${id} has no rollup balance on record, so the move cannot be judged`,
    );
  }
  const wallet = walletAccount(env);
  const expected = BigInt(record.rollupBefore) + atoms;
  const shuttle = legSends(record, "sponsored")[0]?.shuttle;
  const shown = await pollUntil(
    async () => {
      if (!shuttle || !(await shuttleClosed(env.solana, new PublicKey(shuttle)))) return null;
      const held = await readTokenBalance(env.rollup, wallet);
      return held !== null && held >= expected ? held : null;
    },
    env.clock,
    DELEGATION_SHOWN_WITHIN_MS,
    POLL_MS,
  );
  if (shown === null && !record.seat) {
    const held = await readTokenBalance(env.rollup, wallet).catch(() => null);
    const shuttleOpen =
      shuttle !== undefined && !(await shuttleClosed(env.solana, new PublicKey(shuttle)));
    if (held !== null && held >= expected && shuttleOpen) {
      await env.journal.markNeedsCheck(env.owner.toBase58(), id, "settlement-unverified");
      return waiting(
        id,
        `${SETTLEMENT_UNVERIFIED} Your USDC is in your own balance in the rollup, where it shows ${held} atoms. It is not credited to your account automatically. Return it to your wallet under transfers that need attention, or wait and check again. Nothing is sent again, and the fee is not charged again.`,
      );
    }
    return waiting(
      id,
      `The move landed on Solana, but this deposit's transfer into the rollup has not finished yet (the rollup is to show ${expected} atoms). A balance that rose for another reason is not taken for it. It is looked at again next time; nothing is sent again.`,
    );
  }
  if (record.needsCheck) await env.journal.markNeedsCheck(env.owner.toBase58(), id, null);
  if (!walletSignsOnRollup(env) && !record.seat) {
    return waiting(
      id,
      "The last step of this deposit needs a wallet signature on the rollup, which this deployment does not take. Your USDC is safe in your own balance in the rollup: return it to your wallet under transfers that need attention. Nothing is sent again.",
    );
  }
  const settled = await settledRollupSend(env, id, record.seat);
  if (settled === "landed") {
    await finishWhenFinalized(env, id);
    return { status: "done", id, atoms, next: "syncView" };
  }
  if (typeof settled === "object" && "failed" in settled) {
    return strandedInBalance(id, settled.failed);
  }
  if (settled !== "none") return settled;
  const held = await readTokenBalance(env.rollup, wallet);
  if (held === null) return waiting(id, "The rollup does not show the owner's balance yet.");
  const sent = await signedAndRecordedOnRollup(
    env,
    id,
    [depositInstruction(env, atoms)],
    { kind: "seat-deposit", atoms },
    held,
  );
  if ("status" in sent) return sent;
  const result = await sentOnRollup(env, sent, env.rollup, id);
  if (result.state === "failed") {
    await env.journal.clearSeatSend(owner, id);
    return strandedInBalance(id, result.error);
  }
  if (result.state === "unconfirmed") {
    return waiting(
      id,
      withBroadcastError(
        "The deposit into the seat was sent but its status did not show in time. It is judged from the rollup's status next time; it is never sent again.",
        result.broadcastError,
      ),
    );
  }
  await env.journal.markSeatLanded(owner, id);
  await finishWhenFinalized(env, id);
  return { status: "done", id, atoms, next: "syncView" };
}

/** The gasless move landed and the program refused the deposit: nothing is sent again, the USDC sits in the owner's own rollup balance, and the record stays so the deposit can be tried again or the USDC returned. */
function strandedInBalance(id: string, error: string): DepositOutcome {
  if (errorCode(error) === LAYOUT_NOT_ACTIVE) {
    return refuse(
      "upgrade-under-way",
      `${UPGRADE_UNDER_WAY} Your USDC is safe in your trading balance. Press Try the deposit again under transfers that need attention once the upgrade is done.`,
    );
  }
  return strandedBy(id, error, true, "balance");
}

/** Sends the deposit key's recorded deposit into the seat and settles the record by what the rollup shows. */
async function sendAndSettle(
  env: TransferEnv,
  id: string,
  atoms: bigint,
  sent: { raw: Uint8Array; signature: string },
  keyRollup: SolanaRpc,
): Promise<DepositOutcome> {
  const owner = env.owner.toBase58();
  const result = await sentOnRollup(env, sent, keyRollup, id);
  if (result.state === "failed") {
    return strand(env, id, result.error);
  }
  if (result.state === "unconfirmed") {
    return waiting(
      id,
      withBroadcastError(
        `The deposit into the seat was sent but its status did not show in time. It is judged from the rollup's status next time; it is never sent again.`,
        result.broadcastError,
      ),
    );
  }
  await env.journal.markSeatLanded(owner, id);
  await finishWhenFinalized(env, id);
  return { status: "done", id, atoms, next: "syncView" };
}

/**
 * Closes out a deposit the program refused. The refusal is final (the seat
 * send failed at finalized) and the tokens wait in the deposit key's rollup
 * balance, which "Put it in my account" credits, so the record is marked
 * stranded and finished as soon as every send of it is final, and no later than
 * the next look. While the move into the rollup is only confirmed its record
 * stays, with its signature and expiry, so a new deposit cannot start before
 * that move has settled; "Try the deposit again" credits the key's balance from
 * that state.
 */
async function strand(env: TransferEnv, id: string, error: string): Promise<DepositOutcome> {
  const owner = env.owner.toBase58();
  await env.journal.clearSeatSend(owner, id);
  if (errorCode(error) === LAYOUT_NOT_ACTIVE) {
    return refuse(
      "upgrade-under-way",
      `${UPGRADE_UNDER_WAY} Your USDC is safe in this browser's deposit key. Press Try the deposit again under transfers that need attention once the upgrade is done.`,
    );
  }
  await env.journal.markStranded(owner, id);
  return strandedBy(id, error, !(await finishWhenFinalized(env, id)));
}

/** The move into the rollup landed and the deposit was refused: nothing was sent again, and the tokens wait in the deposit key's rollup balance. */
function strandedBy(
  id: string,
  error: string,
  recordKept: boolean,
  holder: "key" | "balance" = "key",
): DepositOutcome {
  const code = errorCode(error);
  const why =
    code === CUSTODY_CAP_REACHED
      ? "The exchange is at its deposit limit right now."
      : code === ACCOUNT_MISSING
        ? "Your wallet has no open account on the exchange."
        : code === SEAT_TABLE_FULL
          ? "New trading accounts are full right now. Try again later."
          : code === SEAT_DEPOSIT_TOO_SMALL
            ? "Your first deposit was too small to open your trading account."
            : "The exchange did not accept the last step.";
  return {
    status: "stranded",
    id,
    recordKept,
    message: `${why} Your USDC left your wallet and is safe: ${
      holder === "balance"
        ? "it is in your own balance in the rollup"
        : "it is held by this browser's deposit key"
    }. You do not need to send more, and the fee is not charged again.`,
  };
}

/**
 * Moves `input.amount` of the owner's quote token from the wallet into the
 * seat: step 1 (the wallet's only signature, a plain Solana transaction with
 * the owner as its one signer) pays it to the deposit key, step 2 (signed and
 * paid by the key) moves it into the rollup as the key's balance, step 3
 * (signed by the key) deposits it as collateral for the owner.
 * Every send is journaled before it is broadcast, and a run that finds a
 * journal record carries it on without repeating a step that may have landed,
 * asking when it cannot tell. One transfer runs at a time per owner across
 * tabs. When it is done the caller refreshes its view.
 */
export function deposit(env: TransferEnv, input: DepositInput): Promise<DepositOutcome> {
  return underLock(env, async () => {
    let atoms: bigint;
    try {
      atoms = tokenAtoms(input.amount, env.decimals);
    } catch (error) {
      return refuse("invalid-amount", (error as Error).message);
    }
    const stale = await intentRefusal(env, "deposit", input.intent);
    if (stale) return stale;
    const begun = await beginOperation(
      env,
      "deposit",
      atoms,
      input.intent?.kind === "resume" ? input.intent.id : undefined,
    );
    if ("status" in begun) return begun;
    if (!begun.record && input.intent?.kind === "resume") {
      return refuse(
        "record-changed",
        "This transfer sent nothing and is gone, so it is not carried on. Nothing was sent.",
      );
    }
    let broadcastError: string | null = null;
    if (!begun.record) {
      const gate = await depositRefusal(env, atoms);
      if ("status" in gate) return gate;
      const moved = walletSignsOnRollup(env)
        ? await moveIntoOwnerRollup(env, begun.id, atoms, gate.wallet)
        : await fundDepositKey(env, begun.id, atoms, gate.wallet);
      if ("status" in moved) return moved;
      broadcastError = moved.broadcastError;
    }
    const outcome = await carryOn(env, begun.id, atoms, input.answer);
    return outcome.status === "waiting" || outcome.status === "unknown"
      ? { ...outcome, message: withBroadcastError(outcome.message, broadcastError) }
      : outcome;
  });
}

/**
 * Puts into the account whatever the deposit key still holds in the rollup
 * when no transfer is open: the way back for tokens left there by a deposit
 * whose record is gone. The whole balance is credited in one deposit signed
 * by the key and journaled with its record before it is sent, so an
 * interrupted run is carried on like any deposit and never sent twice.
 */
export function recoverDepositKey(env: TransferEnv): Promise<DepositOutcome> {
  return underLock(env, async () => {
    const owner = env.owner.toBase58();
    if ((await env.journal.unfinished(owner)).length > 0) {
      return refuse(
        "unfinished-operation",
        "Another transfer is not finished yet. Finish it first. Nothing was sent.",
      );
    }
    if (!(await env.exchange.accountOpen())) {
      return refuse(
        "account-not-open",
        "This wallet has no open account on the exchange. Nothing was sent.",
      );
    }
    const keyRollup = await env.depositRollup();
    const held = await readTokenBalance(
      keyRollup,
      depositKeyAccount(env.depositKey.publicKey, env.mint),
    );
    if (held === null) {
      return refuse(
        "rollup-unreadable",
        "The rollup does not show the deposit key's balance. Nothing was sent.",
      );
    }
    if (held === 0n) {
      return refuse("nothing-to-recover", "The deposit key holds nothing in the rollup.");
    }
    const shape = { kind: "key-deposit", atoms: held, key: env.depositKey.publicKey } as const;
    const signed = await signedWithDepositKey(env, [keyDepositInstruction(env, held)], shape, held);
    if ("status" in signed) return signed;
    const id = env.newId();
    await env.journal.record(owner, {
      id,
      kind: "deposit",
      atoms: held.toString(),
      step: "deposit",
      rollupBefore: "0",
      depositKey: env.depositKey.publicKey.toBase58(),
      seat: signed.seat,
      sends: [],
    });
    return sendAndSettle(env, id, held, signed, keyRollup);
  });
}
