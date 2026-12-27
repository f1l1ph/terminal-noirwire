import { describe, expect, it } from "vitest";
import {
  addExitRow,
  allowsExitList,
  canAddExit,
  DEFAULT_EXIT_CAPABILITY,
  exitListNotice,
  exitRowLines,
  exitRowReports,
  ladderRows,
  MAX_EXITS_PER_POSITION,
  splitExitRows,
  ticketExitListView,
  type ExitCapability,
  type ExitRow,
} from "@/lib/trading/exitList";
import { exitOutcome, maxLossOnStop } from "@/lib/trading/ticketExits";

const WIDE: ExitCapability = { takeProfits: 4, stopLosses: 4 };

function tp(id: string, price: string, size: ExitRow["size"] = { mode: "whole" }): ExitRow {
  return { id, kind: "takeProfit", input: { source: "price", text: price }, size };
}

function sl(id: string, price: string, size: ExitRow["size"] = { mode: "whole" }): ExitRow {
  return { id, kind: "stopLoss", input: { source: "price", text: price }, size };
}

function amount(text: string): ExitRow["size"] {
  return { mode: "amount", text };
}

function view(rows: ExitRow[], overrides: { long?: boolean; capability?: ExitCapability } = {}) {
  return ticketExitListView({
    rows,
    long: overrides.long ?? true,
    entry: "150",
    size: "3",
    tick: "0.01",
    lot: "0.001",
    priceDecimals: 2,
    takerFeeBps: 5,
    capability: overrides.capability ?? WIDE,
  });
}

describe("the capability flag", () => {
  it("defaults to one take profit and one stop loss, which offers no list", () => {
    expect(DEFAULT_EXIT_CAPABILITY).toEqual({ takeProfits: 1, stopLosses: 1 });
    expect(allowsExitList(DEFAULT_EXIT_CAPABILITY)).toBe(false);
  });

  it("offers the list once more than one of a kind is allowed", () => {
    expect(allowsExitList({ takeProfits: 2, stopLosses: 1 })).toBe(true);
    expect(allowsExitList({ takeProfits: 1, stopLosses: 3 })).toBe(true);
  });
});

describe("adding rows", () => {
  it("stops at the limit for the kind", () => {
    const capability = { takeProfits: 2, stopLosses: 1 };
    let rows: ExitRow[] = [];
    rows = addExitRow(rows, "takeProfit", capability, "a");
    rows = addExitRow(rows, "takeProfit", capability, "b");
    rows = addExitRow(rows, "takeProfit", capability, "c");
    expect(rows.map((row) => row.id)).toEqual(["a", "b"]);
    expect(canAddExit(rows, "takeProfit", capability)).toBe(false);
    expect(canAddExit(rows, "stopLoss", capability)).toBe(true);
  });

  it("never goes past 8 in total, whatever the flag says", () => {
    const capability = { takeProfits: 20, stopLosses: 20 };
    let rows: ExitRow[] = [];
    for (let index = 0; index < 12; index++) {
      rows = addExitRow(rows, index % 2 === 0 ? "takeProfit" : "stopLoss", capability, `r${index}`);
    }
    expect(rows).toHaveLength(MAX_EXITS_PER_POSITION);
  });

  it("starts a row empty and for the whole order", () => {
    const [row] = addExitRow([], "stopLoss", WIDE, "x");
    expect(row).toEqual({ id: "x", kind: "stopLoss", input: null, size: { mode: "whole" } });
  });
});

describe("one row", () => {
  it("is refused on the wrong side of the entry price, with the reason", () => {
    const result = view([tp("a", "140")]);
    expect(result.rows[0]?.message).toContain("has to be above your entry price");
    expect(result.hasError).toBe(true);
    expect(result.rows[0]?.price).toBeNull();
  });

  it("uses the short side for a short", () => {
    expect(view([sl("a", "140")], { long: false }).rows[0]?.message).toContain("above your entry");
    expect(view([sl("a", "160")], { long: false }).rows[0]?.message).toBeNull();
  });

  it("rounds a percent against the trader onto the tick, as a single exit does", () => {
    const result = view([
      {
        id: "a",
        kind: "takeProfit",
        input: { source: "percent", text: "3.333" },
        size: { mode: "whole" },
      },
    ]);
    expect(result.rows[0]?.priceText).toBe("155.00");
    expect(result.rows[0]?.percentText).toBe("3.333");
  });

  it("refuses a price off the tick", () => {
    expect(view([tp("a", "160.005")]).rows[0]?.message).toContain("steps of 0.01");
  });

  it("refuses an amount of zero, off the lot, or above the order", () => {
    expect(view([tp("a", "160", amount("0"))]).rows[0]?.message).toContain("Enter an amount");
    expect(view([tp("a", "160", amount("0.0005"))]).rows[0]?.message).toContain("increments");
    expect(view([tp("a", "160", amount("4"))]).rows[0]?.message).toContain("more than this order");
  });

  it("leaves a row with nothing entered alone: not an error, not sent", () => {
    const result = view([{ id: "a", kind: "takeProfit", input: null, size: { mode: "whole" } }]);
    expect(result.rows[0]?.message).toBeNull();
    expect(result.hasError).toBe(false);
    expect(result.sendable).toEqual([]);
  });
});

describe("across rows", () => {
  it("refuses a second row at the same price and kind", () => {
    const result = view([tp("a", "160"), tp("b", "160.00")]);
    expect(result.rows[0]?.message).toBeNull();
    expect(result.rows[1]?.message).toContain("same price as another take profit");
  });

  it("allows the same price on different kinds' own sides", () => {
    expect(view([tp("a", "160"), sl("b", "140")]).hasError).toBe(false);
  });

  it("refuses rows past the limit for their kind", () => {
    const result = view([tp("a", "160"), tp("b", "161")], {
      capability: { takeProfits: 1, stopLosses: 1 },
    });
    expect(result.rows[1]?.message).toContain("1 take profit");
  });

  it("refuses rows past 8 in total", () => {
    const rows = Array.from({ length: 9 }, (_, index) =>
      tp(`r${index}`, String(160 + index), amount("0.3")),
    );
    const result = view(rows, { capability: { takeProfits: 9, stopLosses: 1 } });
    expect(result.rows[8]?.message).toContain("at most 8");
    expect(result.rows[7]?.message).toBeNull();
  });

  it("allows take profit sizes that add up to more than the position", () => {
    const result = view([tp("a", "160", amount("2")), tp("b", "170", amount("2"))]);
    expect(result.hasError).toBe(false);
  });
});

describe("what an exit sent with an order covers", () => {
  it("names the order, never the position, in what each exit closes", () => {
    const whole = view([tp("a", "160"), tp("b", "170")]);
    expect(whole.rows[0]?.summary).toBe("Closes all of this order at 160.00");
    expect(whole.rows[0]?.summary).not.toContain("position");
    expect(whole.rows[1]?.message).not.toContain("position");
    const part = view([tp("a", "160", amount("1.5"))]);
    expect(part.rows[0]?.summary).toBe("Closes 50% of this order at 160.00");
    expect(view([tp("a", "160", amount("4"))]).rows[0]?.message).toBe(
      "That is more than this order.",
    );
  });
});

describe("take profits that together would close more than the order", () => {
  it("refuses a take profit that closes nothing, so the order is never sent with it", () => {
    const result = view([tp("a", "160"), tp("b", "170")]);
    expect(result.hasError).toBe(true);
    expect(result.rows[1]?.message).toContain("closes nothing");
    expect(result.sendable.map((exit) => exit.id)).toEqual(["a"]);
  });

  it("sends what each take profit closes, not what was typed", () => {
    const result = view([tp("a", "160", amount("2")), tp("b", "170", amount("2"))]);
    expect(result.hasError).toBe(false);
    expect(result.sendable.map((exit) => exit.size)).toEqual(["2", "1"]);
  });

  it("sends no size for an exit that closes all of the order", () => {
    const result = view([tp("a", "160", amount("3")), sl("b", "140")]);
    expect(result.sendable.map((exit) => exit.size)).toEqual([null, null]);
  });
});

describe("the ladder out", () => {
  it("summarises each step as the share it closes", () => {
    const result = view([
      tp("a", "160", amount("1")),
      tp("b", "170", amount("1")),
      tp("c", "180", amount("1")),
    ]);
    expect(result.rows.map((row) => row.summary)).toEqual([
      "Closes 33.3% of this order at 160.00",
      "Closes 33.3% of this order at 170.00",
      "Closes 33.3% of this order at 180.00",
    ]);
  });

  it("closes only what is left when sizes add up to more than the order", () => {
    const result = view([tp("a", "160", amount("2")), tp("b", "170", amount("2"))]);
    expect(result.rows[0]?.summary).toBe("Closes 66.6% of this order at 160.00");
    expect(result.rows[1]?.summary).toBe("Closes 33.3% of this order at 170.00");
  });

  it("shows a whole percent without a decimal and never rounds a share up", () => {
    const result = view([tp("a", "160", amount("1.5"))]);
    expect(result.rows[0]?.summary).toBe("Closes 50% of this order at 160.00");
    const sixth = view([tp("a", "160", amount("0.5"))]);
    expect(sixth.rows[0]?.summary).toBe("Closes 16.6% of this order at 160.00");
  });

  it("works through take profits from the nearest price, whatever order the rows are in", () => {
    const result = view([tp("far", "170", amount("2")), tp("near", "160", amount("2"))]);
    expect(result.rows[0]?.summary).toBe("Closes 33.3% of this order at 170.00");
    expect(result.rows[1]?.summary).toBe("Closes 66.6% of this order at 160.00");
  });

  it("says when earlier take profits already close everything", () => {
    const result = view([tp("a", "160"), tp("b", "170")]);
    expect(result.rows[0]?.summary).toBe("Closes all of this order at 160.00");
    expect(result.rows[1]?.message).toBe(
      "This take profit closes nothing: earlier take profits already close all of this order. Remove it or lower their amounts.",
    );
  });

  it("totals the profit if every take profit fills in order, from the existing maths", () => {
    const result = view([tp("a", "160", amount("1")), tp("b", "170", amount("2"))]);
    const first = exitOutcome({
      long: true,
      entry: "150",
      price: "160",
      size: "1",
      takerFeeBps: 5,
    });
    const second = exitOutcome({
      long: true,
      entry: "150",
      price: "170",
      size: "2",
      takerFeeBps: 5,
    });
    expect(result.totalProfit).toBe((first ?? 0n) + (second ?? 0n));
    expect(result.rows[0]?.outcome).toBe(first);
    expect(result.rows[1]?.outcome).toBe(second);
  });

  it("has no total without a take profit", () => {
    expect(view([sl("a", "140")]).totalProfit).toBeNull();
  });

  it("totals the loss at the nearest stop's worst price", () => {
    const result = view([sl("far", "130"), sl("near", "145")]);
    const near = maxLossOnStop({
      long: true,
      entry: "150",
      stop: "145",
      size: "3",
      takerFeeBps: 5,
      tick: "0.01",
      priceDecimals: 2,
    });
    expect(result.maxLoss).toEqual({ basis: "stop", amount: near });
  });

  it("takes the nearest stop of a short as the lowest", () => {
    const result = view([sl("far", "170"), sl("near", "155")], { long: false });
    const near = maxLossOnStop({
      long: false,
      entry: "150",
      stop: "155",
      size: "3",
      takerFeeBps: 5,
      tick: "0.01",
      priceDecimals: 2,
    });
    expect(result.maxLoss?.amount).toBe(near);
  });
});

describe("which rows are guaranteed", () => {
  it("guarantees the first take profit and the first stop loss only", () => {
    const result = view([
      tp("a", "160"),
      sl("b", "140"),
      tp("c", "170", amount("1")),
      sl("d", "130"),
    ]);
    expect(result.rows.map((row) => row.guaranteed)).toEqual([true, true, false, false]);
  });
});

describe("what travels with the order", () => {
  const rows = [tp("a", "160"), tp("b", "170"), sl("c", "140"), sl("d", "130")];

  it("sends the guaranteed rows first, then the rest in order", () => {
    expect(splitExitRows(rows, 3)).toEqual({
      travels: [rows[0], rows[2], rows[1]],
      follows: [rows[3]],
    });
  });

  it("sends nothing with the order for 0 and everything for a big number", () => {
    expect(splitExitRows(rows, 0)).toEqual({
      travels: [],
      follows: [rows[0], rows[2], rows[1], rows[3]],
    });
    expect(splitExitRows(rows, 99).follows).toEqual([]);
  });

  it("keeps only rows that can be sent", () => {
    const result = view([tp("a", "160"), tp("b", "140"), sl("c", "")]);
    expect(result.sendable.map((row) => row.id)).toEqual(["a"]);
  });
});

describe("the even-split helper", () => {
  it("lays 3 equal steps between two prices with sizes that add up to the order", () => {
    const rows = ladderRows({
      from: "160",
      to: "180",
      steps: 3,
      size: "3",
      lot: "0.001",
      long: true,
      tick: "0.01",
      priceDecimals: 2,
      idFor: (index) => `l${index}`,
    });
    expect(rows?.map((row) => row.input?.text)).toEqual(["160.00", "170.00", "180.00"]);
    expect(rows?.map((row) => row.size)).toEqual([amount("1"), amount("1"), amount("1")]);
  });

  it("gives the last step what is left of an uneven split", () => {
    const rows = ladderRows({
      from: "160",
      to: "180",
      steps: 3,
      size: "1",
      lot: "0.001",
      long: true,
      tick: "0.01",
      priceDecimals: 2,
      idFor: (index) => `l${index}`,
    });
    expect(rows?.map((row) => row.size)).toEqual([
      amount("0.333"),
      amount("0.333"),
      amount("0.334"),
    ]);
  });

  it("rounds a step price against the trader: up for a long, down for a short", () => {
    const base = {
      from: "160",
      to: "160.05",
      steps: 3,
      size: "3",
      lot: "0.001",
      tick: "0.01",
      priceDecimals: 2,
      idFor: (i: number) => `l${i}`,
    };
    expect(ladderRows({ ...base, long: true })?.map((row) => row.input?.text)).toEqual([
      "160.00",
      "160.03",
      "160.05",
    ]);
    expect(
      ladderRows({ ...base, long: false, from: "160.05", to: "160" })?.map(
        (row) => row.input?.text,
      ),
    ).toEqual(["160.05", "160.02", "160.00"]);
  });

  it("makes nothing from one step, more than 8, equal prices or unreadable prices", () => {
    const base = {
      from: "160",
      to: "180",
      steps: 3,
      size: "3",
      lot: "0.001",
      long: true,
      tick: "0.01",
      priceDecimals: 2,
      idFor: (i: number) => `l${i}`,
    };
    expect(ladderRows({ ...base, steps: 1 })).toBeNull();
    expect(ladderRows({ ...base, steps: 9 })).toBeNull();
    expect(ladderRows({ ...base, to: "160" })).toBeNull();
    expect(ladderRows({ ...base, from: "abc" })).toBeNull();
  });
});

describe("what happened to each row", () => {
  const rows = [
    { id: "a", kind: "takeProfit" as const, price: "160.00" },
    { id: "b", kind: "takeProfit" as const, price: "170.00" },
    { id: "c", kind: "takeProfit" as const, price: "180.00" },
    { id: "d", kind: "stopLoss" as const, price: "140.00" },
  ];
  const split = splitExitRows(rows, 2);

  it("reports set, refused for room and not sent after a full fill", () => {
    const reports = exitRowReports({
      split,
      order: "filled",
      refusals: { c: "There is no room for another exit. Nothing was changed." },
    });
    expect(exitRowLines(reports)).toEqual([
      "Take profit 1 set at 160.00.",
      "Stop loss 1 set at 140.00.",
      "Take profit 2 set at 170.00.",
      "Take profit 3 at 180.00 was not set: There is no room for another exit. Your order and your other exits are not affected.",
    ]);
  });

  it("sends only what travelled when the order fills in part", () => {
    const lines = exitRowLines(exitRowReports({ split, order: "partial", refusals: {} }));
    expect(lines).toEqual([
      "Take profit 1 set at 160.00.",
      "Stop loss 1 set at 140.00.",
      "Take profit 2 at 170.00 was not sent: Your order filled only in part, so only the exits sent with it apply. Set it on the position.",
      "Take profit 3 at 180.00 was not sent: Your order filled only in part, so only the exits sent with it apply. Set it on the position.",
    ]);
  });

  it("sends nothing when the order rests", () => {
    const lines = exitRowLines(exitRowReports({ split, order: "resting", refusals: {} }));
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe(
      "Take profit 1 at 160.00 was not sent: Your order has not filled yet. Set it on the position once it fills.",
    );
  });

  it("says so when the order did not fill", () => {
    const lines = exitRowLines(exitRowReports({ split, order: "notFilled", refusals: {} }));
    expect(lines[0]).toBe("Take profit 1 at 160.00 was not sent: Your order did not fill.");
  });

  it("gives every exit exactly one line", () => {
    const reports = exitRowReports({
      split,
      order: "partial",
      refusals: { d: "There is no room for another exit." },
    });
    const lines = exitRowLines(reports);
    expect(lines).toHaveLength(rows.length);
    expect(lines.filter((line) => line.startsWith("Stop loss 1 "))).toHaveLength(1);
  });
});

describe("the notice for the positions area", () => {
  it("carries one line per row and no failure, so the order is never reported as failed", () => {
    const rows = [
      { id: "a", kind: "takeProfit" as const, price: "160.00" },
      { id: "b", kind: "takeProfit" as const, price: "170.00" },
    ];
    const notice = exitListNotice(
      exitRowReports({
        split: splitExitRows(rows, 2),
        order: "filled",
        refusals: { b: "No room." },
      }),
    );
    expect(notice.failure).toBeNull();
    expect(notice.lines).toEqual([
      "Take profit 1 set at 160.00.",
      "Take profit 2 at 170.00 was not set: No room. Your order and your other exits are not affected.",
    ]);
  });
});
