import { opensAtText } from "../market-data/session";

/**
 * The next layout's refusals a trader's own call can meet, by the numbers the
 * program gives them. The rest of its new errors come from steps only the
 * exchange's operators run.
 */
export const NEXT_PROGRAM_ERROR = {
  heapFull: 188,
  riskPageMismatch: 192,
  riskRowMissing: 193,
  featureGateClosed: 194,
  signedOpenStillValid: 197,
  chainIncomplete: 198,
  poolPageMismatch: 199,
  cancelLimitInvalid: 201,
  exitInvalid: 203,
  exitLimit: 204,
  exitNotFound: 205,
  heapShort: 207,
  heapBestEffortFull: 208,
  exitOnClosingOrder: 209,
  sessionClosed: 220,
  marketExtMissing: 225,
  marginModeLocked: 235,
  isolatedNeedsInlineSlot: 236,
  isolatedBucketShort: 237,
  isolatedDebtOutstanding: 238,
  notIsolated: 239,
  isolatedInflowClosed: 240,
  inboxClosed: 268,
  depositTooSmall: 269,
  inboxFull: 270,
  custodyShort: 302,
  pauseNotSettled: 306,
  profitWaiting: 311,
  principalUnnamed: 313,
  depositClaimEmpty: 331,
} as const;

const E = NEXT_PROGRAM_ERROR;

const RELOAD =
  "The request did not name every account the exchange needed. Reload the page and try again. Nothing was changed.";
const EXITS_NOT_READY =
  "This market's take profit and stop loss list is not ready, so none can be set right now. This is on our side. Nothing was changed. Try again later.";

const SENTENCES: Readonly<Record<number, string>> = {
  [E.heapFull]:
    "This market has no room for another take profit or stop loss right now. Nothing was changed. Try again later.",
  [E.riskPageMismatch]: RELOAD,
  [E.riskRowMissing]: "This market is not set up for trading yet. Nothing was changed.",
  [E.featureGateClosed]:
    "The exchange has this feature switched off right now. Nothing was changed. Try again later.",
  [E.signedOpenStillValid]:
    "Your account can be closed once the message that opened it has expired, in a minute or two. Nothing was changed.",
  [E.chainIncomplete]: RELOAD,
  [E.poolPageMismatch]: RELOAD,
  [E.cancelLimitInvalid]:
    "A cancel of every order takes 1 to 32 orders at a time. Nothing was cancelled.",
  [E.exitInvalid]:
    "The take profit or stop loss was refused: its price or size does not fit the position, the price, or the market. Nothing was changed.",
  [E.exitLimit]:
    "This position already carries eight take profits and stop losses, the most it can hold. Remove one first. Nothing was changed.",
  [E.exitNotFound]:
    "That take profit or stop loss is no longer set, so there was nothing to remove. Nothing was changed.",
  [E.heapShort]: EXITS_NOT_READY,
  [E.heapBestEffortFull]:
    "This market has no room right now for take profits and stop losses beyond the first of each kind. Nothing was changed. Try again later.",
  [E.exitOnClosingOrder]:
    "Take profits and stop losses go with an order only when it opens or adds to a position. Send the order on its own. No fill occurred.",
  [E.sessionClosed]:
    "This market is closed. Only an order that reduces your position can be placed until it reopens. No fill occurred.",
  [E.marketExtMissing]:
    "The request did not name this market's funding account. Reload the page and try again. No fill occurred.",
  [E.marginModeLocked]:
    "The margin mode can change only while you hold no position, order, take profit or stop loss on this market. Nothing was changed.",
  [E.isolatedNeedsInlineSlot]:
    "Isolated margin needs one of your four main position places free, and all four are in use. Close a position first. Nothing was changed.",
  [E.isolatedBucketShort]:
    "That is more than this position's isolated margin can give up, since it must keep its initial margin. Nothing moved.",
  [E.isolatedDebtOutstanding]:
    "This position's isolated margin is in debt. Add margin to repay it before going back to cross margin. Nothing was changed.",
  [E.notIsolated]:
    "This market is held in cross margin, so it has no isolated margin to add to or take from. Nothing moved.",
  [E.isolatedInflowClosed]:
    "Isolated margin is switched off right now, so money goes in only to repay a debt. Nothing moved.",
  [E.inboxClosed]: "The exchange takes no new deposits right now. Try again later. Nothing moved.",
  [E.depositTooSmall]:
    "The deposit is below the smallest amount the exchange takes. Nothing moved.",
  [E.inboxFull]:
    "The exchange's deposit queue is full right now. Try again in a few minutes. Nothing moved.",
  [E.custodyShort]:
    "The exchange cannot pay this out right now. This is on our side. Try again later. Nothing moved.",
  [E.pauseNotSettled]:
    "The exchange is settling funding after a pause, so it takes no new requests yet. Try again in a few minutes. Nothing was changed.",
  [E.profitWaiting]: profitWaitingText(null, 0),
  [E.principalUnnamed]:
    "The withdrawal did not name the account that keeps what you paid in. Reload the page and try again. Nothing moved.",
  [E.depositClaimEmpty]: "There is nothing waiting to be claimed from that deposit. Nothing moved.",
};

/** One plain sentence for a next-layout refusal a trader can meet, or null for any other number. */
export function describeNextLayoutError(number: number): string | null {
  return SENTENCES[number] ?? null;
}

/**
 * When profit stops waiting: `profitWaitSeconds` after the latest time a perp
 * market was found unsettled. Null while no market has such a time.
 */
export function profitFreesAtMs(
  settledAt: readonly bigint[],
  profitWaitSeconds: number,
  now: number,
): number | null {
  const latest = settledAt.reduce((most, at) => (at > most ? at : most), 0n);
  if (latest <= 0n) return null;
  const freesAt = (Number(latest) + profitWaitSeconds) * 1000;
  return (Number(latest) + profitWaitSeconds) * 1000;
}

/** The refusal of a withdrawal that would take out profit while it waits, with when it frees up where that is known and still ahead. */
export function profitWaitingText(freesAtMs: number | null, now: number): string {
  const lead =
    "Profit above what you paid in waits until every market has settled, so only up to what you paid in can be withdrawn now.";
  const when =
    freesAtMs !== null && freesAtMs > now
      ? ` The rest can be withdrawn from about ${opensAtText(freesAtMs, now)}.`
      : " The rest can be withdrawn once every market has settled.";
  return `${lead}${when} Nothing moved.`;
}
