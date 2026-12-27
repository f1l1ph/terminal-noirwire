import {
  DEFAULT_EXIT_CAPABILITY,
  exitRowReports,
  splitExitRows,
  type ExitCapability,
  type ExitRowReport,
  type SplitExits,
} from "./exitList";
import type { TriggerKind } from "./types";

/** One exit an order carries: every amount is a decimal string. A null `size` is the whole of what the order opens; a null `worstPrice` leaves the worst price to the exchange. */
export interface OrderExit {
  id: string;
  kind: TriggerKind;
  price: string;
  worstPrice: string | null;
  size: string | null;
}

/** What came of the exits an order was sent with. */
export interface OrderExitsOutcome {
  /** The ids sent with the order, in the order sent. */
  travelled: string[];
  /** The ids that did not fit beside the order, so were not sent. */
  followed: string[];
  /** Why each exit that was not set was not, by id. */
  refusals: Record<string, string>;
}

export const EXIT_DID_NOT_FIT = "It did not fit beside the order. Set it on the position.";
export const EXIT_NOT_REPORTED =
  "The exchange did not report this exit. Check the position before you rely on it.";
export const EXIT_COVERS_NO_LOT =
  "It covers no whole lot of this order as it filled, so the exchange set nothing for it.";

/** One exit's result as the exchange wrote it: the handle it was set under, or why it was refused. */
export interface CarriedExitResult {
  handle: bigint | null;
  refusal: string | null;
}

/**
 * What came of each exit, from the results the exchange wrote for the order's
 * call, oldest first. They are matched to the carried exits by position, so
 * when their number is not the number carried no exit is claimed as set.
 */
export function exitsOutcomeOf<T extends { id: string; kind: TriggerKind }>(
  split: SplitExits<T>,
  results: readonly CarriedExitResult[],
): { outcome: OrderExitsOutcome; set: { id: string; kind: TriggerKind; handle: bigint }[] } {
  const refusals: Record<string, string> = {};
  const set: { id: string; kind: TriggerKind; handle: bigint }[] = [];
  const reported = results.length === split.travels.length;
  split.travels.forEach((row, index) => {
    const result = reported ? results[index] : undefined;
    if (result?.handle != null && result.refusal === null) {
      set.push({ id: row.id, kind: row.kind, handle: result.handle });
    } else {
      refusals[row.id] = result?.refusal ?? EXIT_NOT_REPORTED;
    }
  });
  for (const row of split.follows) refusals[row.id] = EXIT_DID_NOT_FIT;
  return {
    outcome: {
      travelled: split.travels.map((row) => row.id),
      followed: split.follows.map((row) => row.id),
      refusals,
    },
    set,
  };
}

type ReportedExit = { id: string; kind: TriggerKind; price: string };

/**
 * What to say of each exit an order was sent with. An order that was refused
 * set none, whatever it was refused for. One that ran has each exit's own
 * outcome, which holds while the order rests too, since a resting order keeps
 * the exits it carried. One that ran and reported none claims none.
 */
export function carriedExitReports(
  rows: readonly ReportedExit[],
  result: { status: string; exits?: OrderExitsOutcome },
): ExitRowReport[] {
  const all = splitExitRows(rows, rows.length);
  if (result.status === "rejected") {
    return exitRowReports({ split: all, order: "notFilled", refusals: {} });
  }
  const { exits } = result;
  if (!exits) {
    const refusals = Object.fromEntries(rows.map((row) => [row.id, EXIT_NOT_REPORTED]));
    return exitRowReports({ split: all, order: "filled", refusals });
  }
  const pick = (ids: readonly string[]) =>
    ids.flatMap((id) => rows.find((row) => row.id === id) ?? []);
  return exitRowReports({
    split: { travels: pick(exits.travelled), follows: pick(exits.followed) },
    order: "filled",
    refusals: exits.refusals,
  });
}

/** How many exits of each kind a position may hold: one of each until the exchange states a limit of its own. */
export function exitCapabilityFor(exitLimit: number | null): ExitCapability {
  if (!exitLimit) return DEFAULT_EXIT_CAPABILITY;
  return { takeProfits: exitLimit, stopLosses: exitLimit };
}
