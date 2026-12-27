import {
  describeNextLayoutError,
  NEXT_PROGRAM_ERROR,
  profitFreesAtMs,
  profitWaitingText,
} from "../rollup/nextRefusals";
import { WIRE_ERROR_OFFSET } from "../rollup/refusals";
import type { NextTransferLayout } from "./nextLayout";

const E = NEXT_PROGRAM_ERROR;

/** The next layout's refusals of a withdrawal that the program words itself. */
const WITHDRAW_WORDED: ReadonlySet<number> = new Set([
  E.riskPageMismatch,
  E.riskRowMissing,
  E.chainIncomplete,
  E.poolPageMismatch,
  E.custodyShort,
  E.pauseNotSettled,
  E.principalUnnamed,
]);

const DEPOSIT_WHY: Readonly<Record<number, string>> = {
  [E.featureGateClosed]: "The exchange takes no deposits into accounts right now.",
  [E.pauseNotSettled]: "The exchange is settling funding after a pause and takes no deposits yet.",
  [E.principalUnnamed]: "The exchange changed a setting while this deposit was on its way.",
};

/** The program's own number in a failed transaction's code, or null for a code from elsewhere. */
const programNumber = (code: number | null): number | null =>
  code !== null && code >= WIRE_ERROR_OFFSET ? code - WIRE_ERROR_OFFSET : null;

/** How a withdrawal refused on the next layout is told: why it stopped, in one plain message. */
export interface NextWithdrawRefusal {
  /** `profit-waiting` while profit above what was paid in is held; anything else the exchange refused. */
  reason: "profit-waiting" | "rollup-refused";
  message: string;
}

/**
 * A withdrawal the next layout refused, by its transaction's code: while
 * profit waits, how much can leave now and from about when the rest can, by
 * `layout` as last read and the clock at `now`; else the program's own
 * sentence. Null for a code only the current layout gives, and for none.
 */
export function nextWithdrawRefusal(
  code: number | null,
  layout: NextTransferLayout | null | undefined,
  now: number,
): NextWithdrawRefusal | null {
  const number = programNumber(code);
  if (number === E.profitWaiting) {
    const freesAtMs = layout ? profitFreesAtMs(layout.settledAt, layout.profitWaitSeconds) : null;
    return { reason: "profit-waiting", message: profitWaitingText(freesAtMs, now) };
  }
  const sentence =
    number !== null && WITHDRAW_WORDED.has(number) ? describeNextLayoutError(number) : null;
  return sentence ? { reason: "rollup-refused", message: sentence } : null;
}

/** Why the next layout did not credit a deposit, by its transaction's code; null for a code it does not give. */
export function nextDepositWhy(code: number | null): string | null {
  const number = programNumber(code);
  return number === null ? null : (DEPOSIT_WHY[number] ?? null);
}
