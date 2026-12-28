import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AccountDock } from "@/components/AccountDock";
import { OrderEntry } from "@/components/OrderEntry";
import { closesSoonAt, opensAtText } from "@/lib/market-data/session";
import type { MarketInfo } from "@/lib/market-data/types";
import type { SessionAdapter } from "@/lib/trading/sessionAdapter";
import { windDownText } from "@/lib/trading/sessionOrders";
import type { Balance, Position } from "@/lib/trading/types";

const NOW = new Date(2026, 11, 23, 15, 45).getTime();
const MINUTE = 60_000;
const CLOSES_AT = new Date(2026, 11, 23, 16, 0).getTime();
const OPENS_AT = new Date(2026, 11, 24, 9, 30).getTime();

const NVDA: MarketInfo = {
  id: "NNVDA-PERP",
  kind: "perp",
  base: "NVDAx",
  quote: "nUSD",
  tickSize: "0.010000",
  lotSize: "0.001000",
  maxLeverage: 5,
  markPrice: "120.000000",
  markPriceUpdatedAtMs: NOW,
  change24hPercent: 0,
  volume24h: "0",
  openInterest: "0",
  group: "stock",
  name: "NVIDIA",
  priceDecimals: 2,
  minOrderNotional: "1.000000",
  session: { open: true, nextChangeAtMs: CLOSES_AT },
};

const CLOSED_NVDA: MarketInfo = { ...NVDA, session: { open: false, nextChangeAtMs: OPENS_AT } };

const FUNDED: Balance = {
  asset: "nUSD",
  available: "1000.000000",
  reserved: "0.000000",
  total: "1000.000000",
};

function ticket(market: MarketInfo, now: number): string {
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
      position={null}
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

function primaryButton(html: string): string {
  const match = html.match(/<button[^>]*h-12 w-full[^>]*>[^<]*<\/button>/);
  if (!match) throw new Error("no primary button");
  return match[0];
}

function statusLines(html: string): string[] {
  return [...html.matchAll(/<p role="status"[^>]*>([^<]*)<\/p>/g)].map((match) => match[1]);
}

const closingTime = opensAtText(CLOSES_AT, NOW);
const mentionsClose = (html: string) =>
  statusLines(html).some((line) => line.includes(closingTime));

describe("when an open market counts as closing soon", () => {
  it("is from exactly 15 minutes before the close", () => {
    expect(closesSoonAt(NVDA, CLOSES_AT - 15 * MINUTE)).toBe(CLOSES_AT);
    expect(closesSoonAt(NVDA, CLOSES_AT - 15 * MINUTE - 1)).toBeNull();
  });

  it("lasts up to the last moment before the close, and not at it", () => {
    expect(closesSoonAt(NVDA, CLOSES_AT - 1)).toBe(CLOSES_AT);
    expect(closesSoonAt(NVDA, CLOSES_AT)).toBeNull();
  });

  it("never applies to a market open around the clock or listed without a session", () => {
    expect(closesSoonAt({ session: { open: true, nextChangeAtMs: null } }, NOW)).toBeNull();
    expect(closesSoonAt({}, NOW)).toBeNull();
  });

  it("never applies to a closed market about to open", () => {
    expect(closesSoonAt(CLOSED_NVDA, OPENS_AT - MINUTE)).toBeNull();
  });
});

describe("the ticket for an open market near its close", () => {
  it("names the closing time at 15:00 before it", () => {
    expect(mentionsClose(ticket(NVDA, CLOSES_AT - 15 * MINUTE))).toBe(true);
  });

  it("names the closing time at 14:59 before it", () => {
    expect(mentionsClose(ticket(NVDA, CLOSES_AT - 14 * MINUTE - 59_000))).toBe(true);
  });

  it("says nothing of the close at 15:01 before it", () => {
    const html = ticket(NVDA, CLOSES_AT - 15 * MINUTE - 1_000);
    expect(mentionsClose(html)).toBe(false);
  });

  it("leaves the order button as it would be with no close coming", () => {
    const warned = primaryButton(ticket(NVDA, CLOSES_AT - 5 * MINUTE));
    expect(warned).not.toContain("Market closed");
    expect(warned).toBe(primaryButton(ticket(NVDA, CLOSES_AT - 60 * MINUTE)));
  });

  it("gives way to the one closed line once the market has closed", () => {
    const html = ticket(CLOSED_NVDA, CLOSES_AT + MINUTE);
    expect(primaryButton(html)).toContain("Market closed");
    expect(statusLines(html)).toHaveLength(1);
    expect(statusLines(html)[0]).toContain(opensAtText(OPENS_AT, CLOSES_AT + MINUTE));
  });
});

const LONG: Position = { market: NVDA.id, size: "2.000", entryPrice: "118.000000" };

function dock(market: MarketInfo, now: number, session?: SessionAdapter): string {
  return renderToStaticMarkup(
    <AccountDock
      session={session}
      tab="positions"
      onTabChange={() => {}}
      positions={[LONG]}
      openOrders={[]}
      ownFills={[]}
      balances={[]}
      collateral={null}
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
    />,
  );
}

describe("a position held in a closed market", () => {
  it("says on its row that the market is closed and when it reopens", () => {
    const now = CLOSES_AT + MINUTE;
    const lines = statusLines(dock(CLOSED_NVDA, now));
    expect(lines.some((line) => line.includes(opensAtText(OPENS_AT, now)))).toBe(true);
  });

  it("says it is closed without a time when the venue gives no opening", () => {
    const html = dock({ ...NVDA, session: { open: false, nextChangeAtMs: null } }, NOW);
    expect(statusLines(html)).toHaveLength(1);
  });

  it("carries no session line while the market is open", () => {
    expect(statusLines(dock(NVDA, NOW))).toHaveLength(0);
  });
});

describe("a position held in a market being closed for good", () => {
  const closing: SessionAdapter = {
    session: (id) =>
      id === NVDA.id
        ? { state: "closed", reopensAt: null, closesAt: null, windDownPrice: "119.50" }
        : null,
  };
  const buttons = (html: string) =>
    [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((match) => match[1]);

  it("says on its row the price it will be settled at", () => {
    expect(statusLines(dock(NVDA, NOW, closing))).toContain(windDownText("119.50"));
  });

  it("offers no close and no reduce, since no order can trade there", () => {
    const shown = buttons(dock(NVDA, NOW, closing));
    expect(shown).not.toContain("Close position");
    expect(shown).not.toContain("Reduce");
    expect(buttons(dock(NVDA, NOW))).toEqual(expect.arrayContaining(["Reduce", "Close position"]));
  });
});
