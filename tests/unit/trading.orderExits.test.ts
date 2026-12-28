import { describe, expect, it } from "vitest";
import {
  carriedExitReports,
  EXIT_DID_NOT_FIT,
  EXIT_NOT_REPORTED,
  exitCapabilityFor,
  exitsOutcomeOf,
  type OrderExit,
} from "@/lib/trading/orderExits";
import { DEFAULT_EXIT_CAPABILITY, exitRowReports, splitExitRows } from "@/lib/trading/exitList";

const exit = (id: string, kind: OrderExit["kind"], price: string): OrderExit => ({
  id,
  kind,
  price,
  worstPrice: null,
  size: null,
});

const ROWS = [
  exit("a", "takeProfit", "160"),
  exit("b", "takeProfit", "170"),
  exit("c", "stopLoss", "140"),
];

describe("what came of the exits an order carried", () => {
  it("gives each carried exit the result the exchange wrote for it, in the order sent", () => {
    const split = splitExitRows(ROWS, 3);
    const outcome = exitsOutcomeOf(split, [
      { handle: 11n, refusal: null },
      { handle: null, refusal: "No room." },
      { handle: 13n, refusal: null },
    ]);
    expect(outcome.travelled).toEqual(["a", "c", "b"]);
    expect(outcome.refusals).toEqual({ c: "No room." });
  });

  it("says an exit that did not fit beside the order was not set", () => {
    const split = splitExitRows(ROWS, 2);
    const outcome = exitsOutcomeOf(split, [
      { handle: 11n, refusal: null },
      { handle: 12n, refusal: null },
    ]);
    expect(outcome.followed).toEqual(["b"]);
    expect(outcome.refusals).toEqual({ b: EXIT_DID_NOT_FIT });
  });

  it("claims no exit the exchange did not report one for", () => {
    const split = splitExitRows(ROWS, 3);
    const outcome = exitsOutcomeOf(split, [{ handle: 11n, refusal: null }]);
    expect(outcome.refusals).toEqual({
      a: EXIT_NOT_REPORTED,
      b: EXIT_NOT_REPORTED,
      c: EXIT_NOT_REPORTED,
    });
  });

  it("reads through the exit report as set and refused rows", () => {
    const split = splitExitRows(ROWS, 3);
    const outcome = exitsOutcomeOf(split, [
      { handle: 11n, refusal: null },
      { handle: null, refusal: "No room." },
      { handle: 13n, refusal: null },
    ]);
    const reports = exitRowReports({ split, order: "filled", refusals: outcome.refusals });
    expect(reports.map((report) => report.outcome.kind)).toEqual(["set", "refused", "set"]);
  });
});

describe("the report of the exits an order carried", () => {
  const kinds = (result: Parameters<typeof carriedExitReports>[1]) =>
    carriedExitReports(ROWS, result).map((report) => report.outcome.kind);

  it("gives each exit its own outcome once the exchange has reported them", () => {
    const outcome = { travelled: ["a", "c"], followed: ["b"], refusals: { b: EXIT_DID_NOT_FIT } };
    expect(kinds({ status: "open", exits: outcome })).toEqual(["set", "set", "refused"]);
  });

  it("says none was sent when the order itself was refused", () => {
    const reports = carriedExitReports(ROWS, { status: "rejected" });
    expect(reports.map((report) => report.outcome)).toEqual([
      { kind: "notSent", order: "notFilled" },
      { kind: "notSent", order: "notFilled" },
      { kind: "notSent", order: "notFilled" },
    ]);
  });

  it("claims none while an order that ran reported no exits", () => {
    const reports = carriedExitReports(ROWS, { status: "filled" });
    expect(reports.map((report) => report.outcome)).toEqual([
      { kind: "refused", reason: EXIT_NOT_REPORTED },
      { kind: "refused", reason: EXIT_NOT_REPORTED },
      { kind: "refused", reason: EXIT_NOT_REPORTED },
    ]);
  });
});

describe("how many exits a position may hold", () => {
  it("is one of each until the exchange states a limit, then that limit", () => {
    expect(exitCapabilityFor(null)).toEqual(DEFAULT_EXIT_CAPABILITY);
    expect(exitCapabilityFor(0)).toEqual(DEFAULT_EXIT_CAPABILITY);
    expect(exitCapabilityFor(8)).toEqual({ takeProfits: 8, stopLosses: 8 });
  });
});
