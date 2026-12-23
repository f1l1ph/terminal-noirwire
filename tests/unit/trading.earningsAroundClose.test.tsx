import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AccountDock } from "@/components/AccountDock";
import { MarketDetails } from "@/components/MarketContextBar";
import { OrderEntry } from "@/components/OrderEntry";
import { EARNINGS, earningsFor } from "@/lib/market-data/earnings";
import type { MarketInfo, MarketSession } from "@/lib/market-data/types";
import {
  CLOSED_AT_RELEASE,
  LARGEST_MOVE_LIQUIDATES,
  OPEN_AT_RELEASE,
} from "@/lib/trading/earningsCopy";
import type { Balance, MarketLimits, Position } from "@/lib/trading/types";

const SAMPLE = vi.hoisted(() => {
  const release = (date: string, movePercent: string) => ({
    date,
    timing: "after-close",
    movePercent,
    sources: [`https://filings.example.com/${date}`],
  });
  return {
    updated: "2026-12-01",
    stocks: {
      NVDA: {
        releases: [release("2026-08-26", "-6.50"), release("2026-11-18", "3.00")],
        next: {
          date: "2026-12-17",
          timing: "after-close",
          confirmed: true,
          source: "https://ir.example.com/calendar",
        },
      },
      TSLA: {
        releases: [release("2026-07-22", "-9.50"), release("2026-10-21", "3.00")],
        next: { date: "2026-12-18", confirmed: false, source: null },
      },
      AAPL: {
        releases: [],
        next: { date: "2026-12-17", confirmed: true, source: null },
      },
      GME: {
        releases: [release("2025-03-25", "11.65"), release("2026-12-08", "-0.31")],
        next: { date: null, confirmed: false, source: null },
      },
    },
  };
});

vi.mock("@/data/earnings.json", () => ({ default: SAMPLE }));

const HOUR = 3_600_000;
/** Thursday 2026-12-17, 12:00 in New York. */
const THURSDAY_NOON = Date.UTC(2026, 11, 17, 17, 0);
/** Friday 2026-12-18, 20:00 in New York. */
const FRIDAY_CLOSE = Date.UTC(2026, 11, 19, 1, 0);
/** Sunday 2026-12-20, 20:00 in New York. */
const SUNDAY_OPEN = Date.UTC(2026, 11, 21, 1, 0);

/** Trades from Sunday evening to Friday evening, New York time. */
const WEEK: MarketSession = {
  open: true,
  nextChangeAtMs: FRIDAY_CLOSE,
  followingChangeAtMs: SUNDAY_OPEN,
};

/** Closed from Thursday 15:00 to Friday 09:00, New York time. */
const HOLIDAY: MarketSession = {
  open: true,
  nextChangeAtMs: Date.UTC(2026, 11, 17, 20, 0),
  followingChangeAtMs: Date.UTC(2026, 11, 18, 14, 0),
};

let zoneBefore: string | undefined;
beforeEach(() => {
  zoneBefore = process.env.TZ;
  process.env.TZ = "America/New_York";
});
afterEach(() => {
  if (zoneBefore === undefined) delete process.env.TZ;
  else process.env.TZ = zoneBefore;
});

function stock(id: string, name: string, session: MarketSession = WEEK): MarketInfo {
  return {
    id,
    kind: "perp",
    base: `${id.slice(1, -5)}x`,
    quote: "nUSD",
    tickSize: "0.010000",
    lotSize: "0.001000",
    maxLeverage: 5,
    markPrice: "120.000000",
    markPriceUpdatedAtMs: THURSDAY_NOON,
    change24hPercent: 0,
    volume24h: "0",
    openInterest: "0",
    group: "stock",
    name,
    priceDecimals: 2,
    minOrderNotional: "1.000000",
    session,
  };
}

const NVDA = stock("NNVDA-PERP", "NVIDIA");
const TSLA = stock("NTSLA-PERP", "Tesla");
const AAPL = stock("NAAPL-PERP", "Apple");
const GME = stock("NGME-PERP", "GameStop");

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

/** Long 10 bought for 1,200 nUSD, at a mark of 120. */
function longIn(market: MarketInfo): Position {
  return {
    market: market.id,
    size: "10.000",
    sizeDecimals: 3,
    entryPrice: "120.000000",
    quote: "-1200.000000",
    maintenanceMarginBps: 500,
  };
}

function collateralOf(total: string): Balance {
  return { asset: "nUSD", available: total, reserved: "0", total };
}

function dock(market: MarketInfo, now = THURSDAY_NOON, collateral = "120"): string {
  return renderToStaticMarkup(
    <AccountDock
      tab="positions"
      onTabChange={() => {}}
      positions={[longIn(market)]}
      openOrders={[]}
      ownFills={[]}
      balances={[]}
      collateral={collateralOf(collateral)}
      marketSettings={(id) => (id === market.id ? market : undefined)}
      marksByMarket={{ [market.id]: { price: "120.000000", time: now } }}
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

/** One section of a card, by its accessible label; empty when the card has none. */
function section(html: string, label: string): string {
  const start = html.indexOf(`<section aria-label="${label}"`);
  return start < 0 ? "" : html.slice(start, html.indexOf("</section>", start));
}

const AHEAD = "Earnings ahead";
const HELD = "Holding through the close";
const count = (html: string, text: string) => html.split(text).length - 1;

describe("a position whose company reports while the market stays open", () => {
  // 120 nUSD of collateral: the line is a 5.26% move away, under the largest past move of 6.50%.
  const html = () => section(dock(NVDA), AHEAD);

  it("names the release today after 4:00 PM New York time, and that the price moves live", () => {
    expect(html()).toContain("NVIDIA reports earnings today after 4:00 PM New York time.");
    expect(html()).toContain(OPEN_AT_RELEASE);
    expect(html()).not.toContain(CLOSED_AT_RELEASE);
  });

  it("gives the past moves and warns that the largest would liquidate the account", () => {
    expect(html()).toContain("Its last 2 earnings moves: largest 6.50%, average 4.75%.");
    expect(html()).toContain(
      `role="status" class="text-warning text-[12px]">${LARGEST_MOVE_LIQUIDATES}`,
    );
  });

  it("offers the cut that survives the largest move rounded up, and the sources", () => {
    expect(html()).toMatch(/<button[^>]*>Reduce to survive a 7% move<\/button>/);
    expect(html()).toContain("Past moves from public filings and prices, updated Dec 1, 2026.");
    expect(count(html(), 'target="_blank" rel="noopener noreferrer"')).toBe(3);
  });

  it("stands apart from the closure: the close is more than a day away, so no closure block", () => {
    expect(dock(NVDA)).not.toContain(`aria-label="${HELD}"`);
  });

  it("does not warn, and says the position survives, when the account is far from its line", () => {
    const far = section(dock(NVDA, THURSDAY_NOON, "500"), AHEAD);
    expect(far).not.toContain(LARGEST_MOVE_LIQUIDATES);
    expect(far).toContain("Your account already survives a 7% move against this position.");
  });
});

describe("the day the release is named by", () => {
  it("is tomorrow the day before, and the weekday two or three days before", () => {
    const wednesday = THURSDAY_NOON - 24 * HOUR;
    expect(dock(NVDA, wednesday)).toContain("NVIDIA reports earnings tomorrow after 4:00 PM");
    expect(dock(NVDA, wednesday - 24 * HOUR)).toContain(
      "NVIDIA reports earnings on Thursday after 4:00 PM",
    );
  });

  it("is not named four days before", () => {
    // Sunday 2026-12-13, 21:00 in New York, after the weekly reopening.
    const html = dock(NVDA, Date.UTC(2026, 11, 14, 2, 0));
    expect(html).not.toContain(AHEAD);
    expect(html).not.toContain("reports earnings");
  });
});

describe("a release whose timing or date the data leaves open", () => {
  it("names the company's usual timing and that the date is not confirmed", () => {
    expect(section(dock(TSLA), AHEAD)).toContain(
      "Tesla reports earnings tomorrow, usually after 4:00 PM New York time (date not yet confirmed by the company).",
    );
  });

  it("gives the day alone, with no market sentence, moves or sources, when nothing else is listed", () => {
    const html = section(dock(AAPL), AHEAD);
    expect(html).toContain("Apple reports earnings today.");
    expect(html).not.toContain(OPEN_AT_RELEASE);
    expect(html).not.toContain(CLOSED_AT_RELEASE);
    expect(html).not.toContain("earnings move");
    expect(html).not.toContain("Sources");
    expect(html).not.toContain("<button");
  });

  it("shows nothing about earnings on a position whose company has no known next date", () => {
    const html = dock(GME);
    expect(html).not.toContain(AHEAD);
    expect(html).not.toContain("reports earnings");
    expect(html).not.toContain("earnings move");
  });
});

describe("the earnings cut beside the liquidation help", () => {
  it("is left out when it would offer the same move as the help above it", () => {
    // Tesla's largest move, 9.50%, rounds up to the 10% the help offers by default.
    const html = dock(TSLA);
    expect(section(html, AHEAD)).not.toContain("10% move");
    expect(count(html, "10% move")).toBe(1);
  });
});

describe("a release that falls inside a closure", () => {
  it("says the price can jump at the reopening, beside the closure block", () => {
    const html = dock(stock("NNVDA-PERP", "NVIDIA", HOLIDAY));
    expect(section(html, AHEAD)).toContain(CLOSED_AT_RELEASE);
    expect(section(html, AHEAD)).not.toContain(OPEN_AT_RELEASE);
    expect(section(html, HELD)).toContain("This market closes at 3:00 PM and reopens Fri 9:00 AM.");
  });

  it("offers no cut while the market is closed, since the ticket takes no order", () => {
    const evening = THURSDAY_NOON + 6 * HOUR;
    const html = section(dock(stock("NNVDA-PERP", "NVIDIA", HOLIDAY), evening), AHEAD);
    expect(html).toContain("NVIDIA reports earnings today after 4:00 PM New York time.");
    expect(html).not.toContain("<button");
    expect(html).not.toContain("Reduce to survive");
  });
});

const FUNDED: Balance = {
  asset: "nUSD",
  available: "1000.000000",
  reserved: "0.000000",
  total: "1000.000000",
};

function ticket(market: MarketInfo, now = THURSDAY_NOON, position: Position | null = null) {
  return renderToStaticMarkup(
    <OrderEntry
      market={market}
      mark={{ price: "120.000000", time: now }}
      now={now}
      hasWallet
      walletReady
      walletLocked={false}
      balances={{ nUSD: FUNDED }}
      accountError={null}
      accountLoaded
      onOrderUnknown={() => {}}
      unknownHold={null}
      onClearUnknownHold={() => {}}
      position={position}
      onCreateWallet={() => {}}
      onFund={async () => ({ kind: "noFaucet" })}
      grantAlreadyUsed={false}
      noFaucet={false}
      quoteSymbol="nUSD"
      placeOrder={async () => {
        throw new Error("unused");
      }}
      onOrderPlaced={() => {}}
      onTransferToSpot={null}
      supportsGoodFor={false}
      placeOrderPending={false}
      ownerAddress="owner"
      gate={null}
      makersListed={false}
      viewOnly={false}
    />,
  );
}

/** The ticket's earnings note, a status region; empty when there is none. */
function note(html: string): string {
  const start = html.indexOf("reports earnings");
  if (start < 0) return "";
  const open = html.lastIndexOf('<div role="status"', start);
  return html.slice(open, html.indexOf("</details>", start));
}

describe("the ticket when an order opens or adds to a position before a release", () => {
  it("names the release, that the market stays open, and the past moves with their sources", () => {
    const html = note(ticket(NVDA));
    expect(html).toContain(
      `NVIDIA reports earnings today after 4:00 PM New York time. ${OPEN_AT_RELEASE}`,
    );
    expect(html).toContain("Its last 2 earnings moves: largest 6.50%, average 4.75%.");
    expect(html).toContain("Sources");
  });

  it("leaves the order button as it was", () => {
    expect(ticket(NVDA)).toMatch(/<button[^>]*h-12 w-full[^>]*>Place test long<\/button>/);
  });

  it("notes it when the order adds to a position on the same side", () => {
    expect(note(ticket(NVDA, THURSDAY_NOON, longIn(NVDA)))).toContain("NVIDIA reports earnings");
  });

  it("does not note it when the order is on the side that closes the position", () => {
    const short = { ...longIn(NVDA), size: "-10.000", quote: "1200.000000" };
    expect(ticket(NVDA, THURSDAY_NOON, short)).not.toContain("reports earnings");
  });

  it("says the price can jump at the reopening when the release falls inside a closure", () => {
    const html = note(ticket(stock("NNVDA-PERP", "NVIDIA", HOLIDAY)));
    expect(html).toContain(CLOSED_AT_RELEASE);
    expect(html).not.toContain(OPEN_AT_RELEASE);
  });

  it("notes nothing four days before, without a known next date, or for a market that follows no company", () => {
    expect(ticket(NVDA, Date.UTC(2026, 11, 14, 2, 0))).not.toContain("reports earnings");
    const gme = ticket(GME);
    expect(gme).not.toContain("reports earnings");
    expect(gme).not.toContain("earnings move");
    const gold = { ...NVDA, id: "NXAU-PERP", name: "Gold", group: "metal" };
    expect(ticket(gold)).not.toContain("earnings");
  });
});

describe("the market details", () => {
  const details = (market: MarketInfo) =>
    renderToStaticMarkup(
      <MarketDetails market={market} earnings={earningsFor(EARNINGS, market.id)} />,
    );

  it("give a stock's past earnings moves with their sources, even with no next date", () => {
    const html = details(GME);
    expect(html).toContain("Past earnings moves (last 2): largest 11.65%, average 5.98%.");
    expect(html).toContain("Past moves from public filings and prices, updated Dec 1, 2026.");
    expect(html).toContain('href="https://filings.example.com/2025-03-25"');
  });

  it("give none for a stock with no listed release, or a market that follows no company", () => {
    expect(details(AAPL)).not.toContain("earnings");
    expect(details({ ...NVDA, id: "NSOL-PERP", group: "crypto" })).not.toContain("earnings");
  });
});
