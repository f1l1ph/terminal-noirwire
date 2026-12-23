import { describe, expect, it } from "vitest";
import shipped from "@/data/earnings.json";
import { EARNINGS, earningsFor, parseEarnings } from "@/lib/market-data/earnings";
import { pastMovesOf } from "@/lib/trading/earningsAhead";

const VALID = {
  updated: "2026-12-01",
  stocks: {
    TEST: {
      releases: [
        {
          date: "2026-11-18",
          timing: "after-close",
          movePercent: "-6.50",
          sources: ["https://example.com/filing", "https://example.com/prices"],
        },
      ],
      next: { date: "2027-02-24", confirmed: false, source: "https://example.com/next" },
    },
  },
};

type Stock = (typeof VALID.stocks)["TEST"];
type Release = Stock["releases"][number];

function withRelease(change: Partial<Record<keyof Release, unknown>>): unknown {
  return {
    ...VALID,
    stocks: {
      TEST: { ...VALID.stocks.TEST, releases: [{ ...VALID.stocks.TEST.releases[0], ...change }] },
    },
  };
}

function withNext(change: Partial<Record<keyof Stock["next"] | "timing", unknown>>): unknown {
  return {
    ...VALID,
    stocks: { TEST: { ...VALID.stocks.TEST, next: { ...VALID.stocks.TEST.next, ...change } } },
  };
}

describe("the earnings file shipped with the terminal", () => {
  it("parses", () => {
    expect(parseEarnings(shipped)).not.toBeNull();
    expect(EARNINGS).not.toBeNull();
  });

  it("lists the four stocks the venue trades", () => {
    expect(Object.keys(EARNINGS?.stocks ?? {}).sort()).toEqual(["AAPL", "GME", "NVDA", "TSLA"]);
  });

  it("carries eight past releases for each stock, with the largest move each one shows", () => {
    const largest = (ticker: string) => pastMovesOf(earningsFor(EARNINGS, `N${ticker}-PERP`)!);
    for (const [ticker, largestBps] of [
      ["NVDA", 874n],
      ["TSLA", 1452n],
      ["AAPL", 735n],
      ["GME", 1165n],
    ] as const) {
      expect(EARNINGS?.stocks[ticker].releases).toHaveLength(8);
      expect(largest(ticker)?.largestBps).toBe(largestBps);
    }
  });

  it("names no next release date yet, so nothing upcoming is shown", () => {
    for (const stock of Object.values(EARNINGS?.stocks ?? {})) {
      expect(stock.next.date).toBeNull();
    }
  });
});

describe("reading earnings data", () => {
  it("accepts a well-formed file", () => {
    expect(parseEarnings(VALID)?.stocks.TEST.releases).toHaveLength(1);
  });

  it("reads nothing from a file that is not the expected shape", () => {
    for (const raw of [null, "{}", [], { stocks: {} }, { updated: "2026-12-01" }]) {
      expect(parseEarnings(raw)).toBeNull();
    }
  });

  it("reads nothing when a date is not a real calendar day", () => {
    expect(parseEarnings({ ...VALID, updated: "2026-02-30" })).toBeNull();
    expect(parseEarnings(withRelease({ date: "18/11/2026" }))).toBeNull();
    expect(parseEarnings(withNext({ date: "2027-2-24" }))).toBeNull();
  });

  it("reads nothing for a release timing it does not know", () => {
    expect(parseEarnings(withRelease({ timing: "during" }))).toBeNull();
    expect(parseEarnings(withNext({ timing: "during" }))).toBeNull();
  });

  it("reads the next release's timing when the file gives one, and none when it does not", () => {
    expect(parseEarnings(withNext({ timing: "before-open" }))?.stocks.TEST.next.timing).toBe(
      "before-open",
    );
    expect(parseEarnings(VALID)?.stocks.TEST.next.timing).toBeUndefined();
  });

  it("reads nothing for a move that is not a percent to at most two decimals", () => {
    for (const movePercent of ["6.505", "6,50", "+6.50", "", -6.5]) {
      expect(parseEarnings(withRelease({ movePercent }))).toBeNull();
    }
  });

  it("reads nothing for a release without a source, or with one that is not an https link", () => {
    expect(parseEarnings(withRelease({ sources: [] }))).toBeNull();
    for (const source of ["http://example.com", "javascript:alert(1)", "example.com"]) {
      expect(parseEarnings(withRelease({ sources: [source] }))).toBeNull();
      expect(parseEarnings(withNext({ source }))).toBeNull();
    }
  });

  it("reads nothing when the next release's fields are missing", () => {
    expect(parseEarnings(withNext({ confirmed: undefined }))).toBeNull();
  });
});

describe("which market follows which company", () => {
  const data = {
    updated: "2026-12-01",
    stocks: Object.fromEntries(
      ["NVDA", "TSLA", "AAPL", "GME"].map((ticker) => [ticker, VALID.stocks.TEST]),
    ),
  } as ReturnType<typeof parseEarnings>;

  it("maps each stock market to its ticker, with the day the data was updated", () => {
    expect(earningsFor(data, "NNVDA-PERP")).toMatchObject({
      ticker: "NVDA",
      updated: "2026-12-01",
    });
    expect(earningsFor(data, "NTSLA-PERP")?.ticker).toBe("TSLA");
    expect(earningsFor(data, "NAAPL-PERP")?.ticker).toBe("AAPL");
    expect(earningsFor(data, "NGME-PERP")?.ticker).toBe("GME");
  });

  it("has none for a market that follows no company", () => {
    for (const id of ["NSOL-PERP", "NXAU-PERP", "NSPYX-PERP", "constructor"]) {
      expect(earningsFor(data, id)).toBeNull();
    }
  });

  it("has none when the data has no entry for the company, or there is no data", () => {
    expect(earningsFor({ updated: "2026-12-01", stocks: {} }, "NNVDA-PERP")).toBeNull();
    expect(earningsFor(null, "NNVDA-PERP")).toBeNull();
  });
});
