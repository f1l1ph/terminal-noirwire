import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AccountDock } from "@/components/AccountDock";
import { HoldingThroughClose } from "@/components/HoldingThroughClose";
import type { MarketEarnings } from "@/lib/market-data/earnings";
import type { MarketInfo, MarketSession } from "@/lib/market-data/types";
import { holdThroughClose } from "@/lib/trading/closeHold";
import { LARGEST_MOVE_LIQUIDATES } from "@/lib/trading/closeHoldCopy";
import type { LiquidationMove } from "@/lib/trading/liquidationRoom";
import type { SafeCut } from "@/lib/trading/positionRisk";
import type { Position } from "@/lib/trading/types";
import { solPerp } from "./support/marketFixtures";

const HOUR = 3_600_000;
/** Friday 2026-12-18, 20:00 in New York. */
const FRIDAY_CLOSE = Date.UTC(2026, 11, 19, 1, 0);
/** Friday 2026-12-18, 12:00 in New York. */
const FRIDAY_NOON = Date.UTC(2026, 11, 18, 17, 0);
/** Sunday 2026-12-20, 20:00 in New York. */
const SUNDAY_OPEN = Date.UTC(2026, 11, 21, 1, 0);

let zoneBefore: string | undefined;
beforeEach(() => {
  zoneBefore = process.env.TZ;
  process.env.TZ = "America/New_York";
});
afterEach(() => {
  if (zoneBefore === undefined) delete process.env.TZ;
  else process.env.TZ = zoneBefore;
});

/** Sample data: three past releases after the close, largest 6.50%, average 4.08%. */
const SAMPLE: MarketEarnings = {
  ticker: "NVDA",
  updated: "2026-12-01",
  releases: [
    {
      date: "2026-05-27",
      timing: "after-close",
      movePercent: "-6.50",
      sources: ["https://filings.example.com/q1"],
    },
    {
      date: "2026-08-26",
      timing: "after-close",
      movePercent: "2.75",
      sources: ["https://filings.example.com/q2"],
    },
    {
      date: "2026-11-18",
      timing: "after-close",
      movePercent: "3.00",
      sources: ["https://filings.example.com/q3"],
    },
  ],
  next: { date: "2026-12-18", confirmed: true, source: "https://ir.example.com/calendar" },
};

const CUT: SafeCut = { kind: "cut", size: "2.5" };

function block({
  session = { open: true, nextChangeAtMs: FRIDAY_CLOSE },
  now = FRIDAY_NOON,
  earnings = SAMPLE,
  move = { kind: "move", bps: 500n },
  safeCutFor = () => CUT,
}: {
  session?: MarketSession;
  now?: number;
  earnings?: MarketEarnings | null;
  move?: LiquidationMove;
  safeCutFor?: (percent: number) => SafeCut;
} = {}): string {
  const hold = holdThroughClose({ market: { session }, earnings, move, now });
  if (!hold) throw new Error("expected the position to be held through a close");
  return renderToStaticMarkup(
    <HoldingThroughClose
      hold={hold}
      marketName="NVIDIA"
      earnings={earnings}
      now={now}
      safeCutFor={safeCutFor}
      onReduceBy={() => {}}
      onClose={() => {}}
    />,
  );
}

const count = (html: string, text: string) => html.split(text).length - 1;

describe("a position held into a close with earnings inside it", () => {
  let html = "";
  beforeEach(() => {
    html = block();
  });

  it("says when the market closes, that it reopens later and that the price can jump", () => {
    expect(html).toContain(
      "This market closes at 8:00 PM and reopens later. The price can jump when it reopens, and you cannot trade in between.",
    );
  });

  it("names the release after today's close", () => {
    expect(html).toContain("NVIDIA reports earnings after the close today.");
    expect(html).not.toContain("not yet confirmed");
  });

  it("gives the past moves and warns that the largest would liquidate the account", () => {
    expect(html).toContain("Its last 3 earnings moves: largest 6.50%, average 4.08%.");
    expect(html).toContain(
      `role="status" class="text-warning text-[12px]">${LARGEST_MOVE_LIQUIDATES}`,
    );
  });

  it("offers the cut that survives the largest move rounded up, and the close", () => {
    expect(html).toContain("Reduce to survive a 7% move");
    expect(html).toMatch(/<button[^>]*>Close position<\/button>/);
  });

  it("names where the figures come from, each source opening in a new tab", () => {
    expect(html).toContain("Past moves from public filings and prices, updated Dec 1, 2026.");
    expect(html).toContain("<details");
    expect(count(html, 'target="_blank" rel="noopener noreferrer"')).toBe(4);
    expect(html).toContain('href="https://filings.example.com/q1"');
    expect(html).toContain('href="https://ir.example.com/calendar"');
  });
});

describe("the parts that depend on the data", () => {
  it("says the date is not confirmed when the company has not confirmed it", () => {
    const unconfirmed = { ...SAMPLE, next: { ...SAMPLE.next, confirmed: false } };
    expect(block({ earnings: unconfirmed })).toContain(
      "NVIDIA reports earnings after the close today (date not yet confirmed by the company).",
    );
  });

  it("does not warn when the largest past move stops at the liquidating move", () => {
    const html = block({ move: { kind: "move", bps: 650n } });
    expect(html).toContain("largest 6.50%");
    expect(html).not.toContain(LARGEST_MOVE_LIQUIDATES);
  });

  it("does not warn while the liquidating move is unknown", () => {
    expect(block({ move: { kind: "unknown" } })).not.toContain(LARGEST_MOVE_LIQUIDATES);
  });

  it("sizes the cut for the largest past move rounded up, else for the move the trader chose", () => {
    const sized = vi.fn((): SafeCut => CUT);
    block({ safeCutFor: sized });
    expect(sized).toHaveBeenCalledWith(7);
    const chosen = vi.fn((): SafeCut => CUT);
    const html = block({ earnings: null, safeCutFor: chosen });
    expect(chosen).toHaveBeenCalledWith(10);
    expect(html).toContain("Reduce to survive a 10% move");
  });

  it("says the position already survives the move when it does", () => {
    expect(block({ safeCutFor: () => ({ kind: "survives" }) })).toContain(
      "Your account already survives a 7% move against this position.",
    );
  });

  it("shows no earnings, moves or sources without data, and no release sentence when it falls outside the closure", () => {
    const bare = block({ earnings: null });
    expect(bare).toContain("This market closes at 8:00 PM");
    expect(bare).not.toContain("reports earnings");
    expect(bare).not.toContain("earnings move");
    expect(bare).not.toContain("Past moves from");
    const outside = block({
      earnings: { ...SAMPLE, next: { ...SAMPLE.next, date: "2026-12-17" } },
    });
    expect(outside).not.toContain("reports earnings");
    expect(outside).toContain("Its last 3 earnings moves");
  });
});

describe("a position in a market already closed", () => {
  const session = { open: false, nextChangeAtMs: SUNDAY_OPEN };
  const now = FRIDAY_CLOSE + HOUR;

  it("says when it reopens as a status line", () => {
    expect(block({ session, now })).toContain(
      `role="status" class="text-warning text-[12px]">This market is closed and reopens Sun 8:00 PM. The price can jump when it reopens.</p>`,
    );
  });

  it("says it reopens later when the session gives no time", () => {
    expect(block({ session: { open: false, nextChangeAtMs: null }, now })).toContain(
      "This market is closed and reopens later.",
    );
  });

  it("names a release before it reopens", () => {
    const beforeOpen: MarketEarnings = {
      ...SAMPLE,
      releases: SAMPLE.releases.map((release) => ({ ...release, timing: "before-open" })),
      next: { ...SAMPLE.next, date: "2026-12-20" },
    };
    expect(block({ session, now, earnings: beforeOpen })).toContain(
      "NVIDIA reports earnings before it reopens.",
    );
  });

  it("offers no cut and no close, since the ticket takes no order until it reopens", () => {
    const sized = vi.fn((): SafeCut => CUT);
    const html = block({ session, now, safeCutFor: sized });
    expect(sized).not.toHaveBeenCalled();
    expect(html).not.toContain("Reduce to survive");
    expect(html).not.toContain("<button");
  });
});

const NVDA: MarketInfo = {
  ...solPerp(),
  id: "NNVDA-PERP",
  base: "NVDAx",
  markPrice: "120.000000",
  group: "stock",
  name: "NVIDIA",
  session: { open: true, nextChangeAtMs: FRIDAY_CLOSE },
};

const LONG_NVDA: Position = { market: NVDA.id, size: "2.000", entryPrice: "118.000000" };

function dock(market: MarketInfo, now: number, position: Position = LONG_NVDA): string {
  return renderToStaticMarkup(
    <AccountDock
      tab="positions"
      onTabChange={() => {}}
      positions={[position]}
      openOrders={[]}
      ownFills={[]}
      balances={[]}
      collateral={null}
      marketSettings={(id) => (id === market.id ? market : undefined)}
      marksByMarket={{ [market.id]: { price: market.markPrice ?? "0", time: now } }}
      now={now}
      hasWallet
      quoteSymbol="nUSD"
      onTransfer={null}
      onClosePosition={() => {}}
      onReducePosition={() => {}}
      onCancelOrder={null}
      cancellingOrderIds={new Set()}
    />,
  );
}

const HELD = 'aria-label="Holding through the close"';

describe("the position card", () => {
  it("carries the block within a day of the close, with the shipped data's empty history", () => {
    const html = dock(NVDA, FRIDAY_NOON);
    expect(html).toContain(HELD);
    expect(html).toContain("This market closes at 8:00 PM and reopens later.");
    expect(html).not.toContain("earnings");
  });

  it("carries none while the close is more than a day away", () => {
    expect(dock(NVDA, FRIDAY_CLOSE - 25 * HOUR)).not.toContain(HELD);
  });

  it("carries none for a market without session changes, such as a crypto market", () => {
    const sol = solPerp({ group: "crypto", session: { open: true, nextChangeAtMs: null } });
    const long = { ...LONG_NVDA, market: sol.id };
    expect(dock(sol, FRIDAY_NOON, long)).not.toContain(HELD);
    expect(dock(solPerp(), FRIDAY_NOON, long)).not.toContain(HELD);
  });

  it("says once, while the market is closed, that it is closed and when it reopens", () => {
    const closed = { ...NVDA, session: { open: false, nextChangeAtMs: SUNDAY_OPEN } };
    const html = dock(closed, FRIDAY_CLOSE + HOUR);
    expect(count(html, "closed")).toBe(1);
    expect(html).toContain("reopens Sun 8:00 PM");
  });
});
