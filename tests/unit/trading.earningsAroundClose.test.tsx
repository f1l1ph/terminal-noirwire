import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AccountDock } from "@/components/AccountDock";
import { OrderEntry } from "@/components/OrderEntry";
import { LARGEST_MOVE_LIQUIDATES } from "@/lib/trading/closeHoldCopy";
import type { MarketInfo } from "@/lib/market-data/types";
import type { Balance, MarketLimits, Position } from "@/lib/trading/types";

const SAMPLE = vi.hoisted(() => ({
  updated: "2026-12-01",
  stocks: {
    NVDA: {
      releases: [
        {
          date: "2026-08-26",
          timing: "after-close",
          movePercent: "-6.50",
          sources: ["https://filings.example.com/q2"],
        },
        {
          date: "2026-11-18",
          timing: "after-close",
          movePercent: "3.00",
          sources: ["https://filings.example.com/q3"],
        },
      ],
      next: { date: "2026-12-18", confirmed: true, source: null },
    },
  },
}));

vi.mock("@/data/earnings.json", () => ({ default: SAMPLE }));

const HOUR = 3_600_000;
/** Friday 2026-12-18, 20:00 in New York. */
const FRIDAY_CLOSE = Date.UTC(2026, 11, 19, 1, 0);
/** Friday 2026-12-18, 12:00 in New York. */
const FRIDAY_NOON = Date.UTC(2026, 11, 18, 17, 0);

let zoneBefore: string | undefined;
beforeEach(() => {
  zoneBefore = process.env.TZ;
  process.env.TZ = "America/New_York";
});
afterEach(() => {
  if (zoneBefore === undefined) delete process.env.TZ;
  else process.env.TZ = zoneBefore;
});

const NVDA: MarketInfo = {
  id: "NNVDA-PERP",
  kind: "perp",
  base: "NVDAx",
  quote: "nUSD",
  tickSize: "0.010000",
  lotSize: "0.001000",
  maxLeverage: 5,
  markPrice: "120.000000",
  markPriceUpdatedAtMs: FRIDAY_NOON,
  change24hPercent: 0,
  volume24h: "0",
  openInterest: "0",
  group: "stock",
  name: "NVIDIA",
  priceDecimals: 2,
  minOrderNotional: "1.000000",
  session: { open: true, nextChangeAtMs: FRIDAY_CLOSE },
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

/** Long 10 bought for 1,200 nUSD, at a mark of 120. */
const LONG: Position = {
  market: NVDA.id,
  size: "10.000",
  sizeDecimals: 3,
  entryPrice: "120.000000",
  quote: "-1200.000000",
  maintenanceMarginBps: 500,
};

function collateralOf(total: string): Balance {
  return { asset: "nUSD", available: total, reserved: "0", total };
}

function dock(collateral: string, now = FRIDAY_NOON): string {
  return renderToStaticMarkup(
    <AccountDock
      tab="positions"
      onTabChange={() => {}}
      positions={[LONG]}
      openOrders={[]}
      ownFills={[]}
      balances={[]}
      collateral={collateralOf(collateral)}
      marketSettings={(id) => (id === NVDA.id ? NVDA : undefined)}
      marksByMarket={{ [NVDA.id]: { price: "120.000000", time: now } }}
      now={now}
      hasWallet
      quoteSymbol="nUSD"
      onTransfer={null}
      onClosePosition={() => {}}
      onReducePosition={() => {}}
      onCancelOrder={null}
      cancellingOrderIds={new Set()}
      limits={new Map([[NVDA.id, LIMITS]])}
    />,
  );
}

describe("a position card held into a close, from the earnings file", () => {
  it("warns when the largest past move is more than the move that liquidates, and offers the cut that survives it", () => {
    // 120 nUSD of collateral: the line is a 5.26% move away, under the largest past move of 6.50%.
    const html = dock("120");
    expect(html).toContain("A move of 5.26% against you liquidates this account.");
    expect(html).toContain("NVIDIA reports earnings after the close today.");
    expect(html).toContain("Its last 2 earnings moves: largest 6.50%, average 4.75%.");
    expect(html).toContain(LARGEST_MOVE_LIQUIDATES);
    expect(html).toContain("Reduce to survive a 7% move");
  });

  it("does not warn, and says the position survives, when the account is far from its line", () => {
    const html = dock("500");
    expect(html).not.toContain(LARGEST_MOVE_LIQUIDATES);
    expect(html).toContain("Your account already survives a 7% move against this position.");
  });

  it("shows nothing of it more than a day before the close", () => {
    const html = dock("120", FRIDAY_CLOSE - 25 * HOUR);
    expect(html).not.toContain("reports earnings");
    expect(html).not.toContain("Reduce to survive a 7% move");
  });
});

const FUNDED: Balance = {
  asset: "nUSD",
  available: "1000.000000",
  reserved: "0.000000",
  total: "1000.000000",
};

function ticket(market: MarketInfo, now: number, position: Position | null = null): string {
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

function statusLines(html: string): string[] {
  return [...html.matchAll(/<p role="status"[^>]*>([^<]*)<\/p>/g)].map((match) => match[1]);
}

const NOTICE =
  "NVIDIA reports earnings after the close today. The price can jump when the market reopens.";

describe("the ticket before a close with earnings inside it", () => {
  it("notes the release when the order opens a position, and leaves the order button as it was", () => {
    const html = ticket(NVDA, FRIDAY_NOON);
    expect(statusLines(html)).toContain(NOTICE);
    expect(html).toMatch(/<button[^>]*h-12 w-full[^>]*>Place test long<\/button>/);
  });

  it("notes it when the order adds to a position on the same side", () => {
    expect(statusLines(ticket(NVDA, FRIDAY_NOON, LONG))).toContain(NOTICE);
  });

  it("does not note it when the order is on the side that closes the position", () => {
    const short = { ...LONG, size: "-10.000", quote: "1200.000000" };
    expect(statusLines(ticket(NVDA, FRIDAY_NOON, short))).not.toContain(NOTICE);
  });

  it("does not note it more than a day before the close, or for a market that follows no company", () => {
    expect(statusLines(ticket(NVDA, FRIDAY_CLOSE - 25 * HOUR))).not.toContain(NOTICE);
    const other = { ...NVDA, id: "NXAU-PERP", name: "Gold", group: "metal" };
    expect(ticket(other, FRIDAY_NOON)).not.toContain("reports earnings");
  });
});
