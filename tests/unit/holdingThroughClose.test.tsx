import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AccountDock } from "@/components/AccountDock";
import { HoldingThroughClose } from "@/components/HoldingThroughClose";
import type { MarketInfo, MarketSession } from "@/lib/market-data/types";
import type { CloseWindow } from "@/lib/trading/closeHold";
import type { Balance, MarketLimits, Position } from "@/lib/trading/types";
import { solPerp } from "./support/marketFixtures";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Friday 2026-12-18, 20:00 in New York. */
const FRIDAY_CLOSE = Date.UTC(2026, 11, 19, 1, 0);
/** Friday 2026-12-18, 12:00 in New York. */
const FRIDAY_NOON = Date.UTC(2026, 11, 18, 17, 0);
/** Thursday 2026-12-17, 21:00 in New York. */
const THURSDAY_NIGHT = Date.UTC(2026, 11, 18, 2, 0);
/** Sunday 2026-12-20, 20:00 in New York. */
const SUNDAY_OPEN = Date.UTC(2026, 11, 21, 1, 0);
/** Thursday 2026-12-17, 17:00 and 18:00 in New York: a metal's daily hour off. */
const GOLD_BREAK = Date.UTC(2026, 11, 17, 22, 0);
const GOLD_BACK = Date.UTC(2026, 11, 17, 23, 0);

let zoneBefore: string | undefined;
beforeEach(() => {
  zoneBefore = process.env.TZ;
  process.env.TZ = "America/New_York";
});
afterEach(() => {
  if (zoneBefore === undefined) delete process.env.TZ;
  else process.env.TZ = zoneBefore;
});

function block(closure: CloseWindow, now: number): string {
  return renderToStaticMarkup(<HoldingThroughClose closure={closure} now={now} />);
}

describe("the block before a long close", () => {
  const closing: CloseWindow = {
    kind: "closing",
    closesAtMs: FRIDAY_CLOSE,
    reopensAtMs: SUNDAY_OPEN,
  };

  it("says when the market closes and reopens, and that the price can jump, in a plain tone", () => {
    expect(block(closing, THURSDAY_NIGHT)).toContain(
      `<p class="text-ink text-[12px]">This market closes Fri 8:00 PM and reopens Sun 8:00 PM. The price can jump when it reopens, and you cannot trade in between.</p>`,
    );
  });

  it("says the reopening is later when the session does not give it", () => {
    expect(block({ ...closing, reopensAtMs: null }, FRIDAY_NOON)).toContain(
      "This market closes at 8:00 PM and reopens later.",
    );
  });

  it("carries no button of its own: the card and the liquidation help above carry the actions", () => {
    const html = block(closing, FRIDAY_NOON);
    expect(html).not.toContain("<button");
    expect(html).not.toContain("Reduce to survive");
  });
});

describe("the block while the market is closed", () => {
  it("says when it reopens as a warning status line", () => {
    expect(block({ kind: "closed", reopensAtMs: SUNDAY_OPEN }, FRIDAY_CLOSE + HOUR)).toContain(
      `<p role="status" class="text-warning text-[12px]">This market is closed and reopens Sun 8:00 PM. The price can jump when it reopens.</p>`,
    );
  });

  it("says it reopens later when the session gives no time", () => {
    expect(block({ kind: "closed", reopensAtMs: null }, FRIDAY_CLOSE + HOUR)).toContain(
      "This market is closed and reopens later.",
    );
  });

  it("is one quiet line during a short break, with no warning", () => {
    const html = block({ kind: "reopeningSoon", reopensAtMs: GOLD_BACK }, GOLD_BACK - 20 * MINUTE);
    expect(html).toContain(`<p class="text-dim text-[12px]">This market reopens at 6:00 PM.</p>`);
    expect(html).not.toContain("text-warning");
    expect(html).not.toContain('role="status"');
    expect(html).not.toContain("jump");
  });
});

const NVDA: MarketInfo = {
  ...solPerp(),
  id: "NNVDA-PERP",
  base: "NVDAx",
  markPrice: "120.000000",
  group: "stock",
  name: "NVIDIA",
  session: { open: true, nextChangeAtMs: FRIDAY_CLOSE, followingChangeAtMs: SUNDAY_OPEN },
};

const GOLD: MarketInfo = {
  ...solPerp(),
  id: "NXAU-PERP",
  base: "XAU",
  markPrice: "2650.000000",
  group: "metal",
  name: "Gold",
};

const LIMITS: MarketLimits = {
  imBps: 2000,
  mmBps: 500,
  takerFeeBps: 5,
  liqPenaltyBps: 200,
  bandBps: 400,
  minSize: "0.001",
  minNotional: "1",
  positionCap: "1000",
  maxOpenOrders: 32,
};

function longOf(market: MarketInfo): Position {
  const size = 10;
  const price = Number(market.markPrice);
  return {
    market: market.id,
    size: size.toFixed(3),
    sizeDecimals: 3,
    entryPrice: price.toFixed(6),
    quote: (-size * price).toFixed(6),
    maintenanceMarginBps: 500,
  };
}

function collateralOf(total: string): Balance {
  return { asset: "nUSD", available: total, reserved: "0", total };
}

function dock(market: MarketInfo, now: number, collateral = "240"): string {
  return renderToStaticMarkup(
    <AccountDock
      tab="positions"
      onTabChange={() => {}}
      positions={[longOf(market)]}
      openOrders={[]}
      ownFills={[]}
      balances={[]}
      collateral={collateralOf(collateral)}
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
      limits={new Map([[market.id, LIMITS]])}
    />,
  );
}

const HELD = 'aria-label="Holding through the close"';
const count = (html: string, text: string) => html.split(text).length - 1;

describe("the position card in a stock market", () => {
  it("carries the block within a day of the weekend close", () => {
    const html = dock(NVDA, FRIDAY_NOON);
    expect(html).toContain(HELD);
    expect(html).toContain("This market closes at 8:00 PM and reopens Sun 8:00 PM.");
  });

  it("offers each action once: the liquidation help's cut and the card's close", () => {
    const html = dock(NVDA, FRIDAY_NOON);
    expect(count(html, "10% move")).toBe(1);
    expect(count(html, ">Close position</button>")).toBe(1);
  });

  it("says nothing about earnings with the shipped data, which names no next release", () => {
    const html = dock(NVDA, FRIDAY_NOON);
    expect(html).not.toContain('aria-label="Earnings ahead"');
    expect(html).not.toContain("earnings");
  });

  it("carries none while the close is more than a day away", () => {
    expect(dock(NVDA, FRIDAY_CLOSE - 25 * HOUR)).not.toContain(HELD);
  });

  it("says once, while the market is closed, that it is closed and when it reopens", () => {
    const closed = { ...NVDA, session: { open: false, nextChangeAtMs: SUNDAY_OPEN } };
    const html = dock(closed, FRIDAY_CLOSE + HOUR);
    expect(count(html, "closed")).toBe(1);
    expect(html).toContain("reopens Sun 8:00 PM");
  });
});

describe("the position card in a metal market", () => {
  const goldWith = (session: MarketSession): MarketInfo => ({ ...GOLD, session });

  it("carries no block while its one-hour break is coming", () => {
    const open = goldWith({
      open: true,
      nextChangeAtMs: GOLD_BREAK,
      followingChangeAtMs: GOLD_BACK,
    });
    expect(dock(open, GOLD_BREAK - 5 * HOUR)).not.toContain(HELD);
  });

  it("says only when it reopens during the last minutes of its break", () => {
    const resting = goldWith({
      open: false,
      nextChangeAtMs: GOLD_BACK,
      followingChangeAtMs: GOLD_BREAK + 24 * HOUR,
    });
    const html = dock(resting, GOLD_BACK - 20 * MINUTE);
    expect(html).toContain(HELD);
    expect(html).toContain("This market reopens at 6:00 PM.");
    expect(html).not.toContain("jump");
  });

  it("carries none for a market without session changes, such as a crypto market", () => {
    const sol = solPerp({ group: "crypto", session: { open: true, nextChangeAtMs: null } });
    expect(dock(sol, FRIDAY_NOON)).not.toContain(HELD);
    expect(dock(solPerp(), FRIDAY_NOON)).not.toContain(HELD);
  });
});
