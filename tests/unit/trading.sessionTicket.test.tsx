import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { OrderEntry } from "@/components/OrderEntry";
import { opensAtText } from "@/lib/market-data/session";
import type { MarketInfo } from "@/lib/market-data/types";
import type { SessionAdapter } from "@/lib/trading/sessionAdapter";
import type { Balance, Position } from "@/lib/trading/types";

const NOW = new Date(2026, 11, 23, 10, 0).getTime();
const REOPENS = NOW + 4 * 3_600_000;

const MARKET: MarketInfo = {
  id: "NGME-PERP",
  kind: "perp",
  base: "GMEx",
  quote: "nUSD",
  tickSize: "0.002000",
  lotSize: "0.000500",
  maxLeverage: 5,
  markPrice: "22.000000",
  markPriceUpdatedAtMs: NOW,
  change24hPercent: 0,
  volume24h: "0",
  openInterest: "0",
  group: "stock",
  name: "GameStop",
  priceDecimals: 3,
  minOrderNotional: "1.000000",
};

const FUNDED: Balance = {
  asset: "nUSD",
  available: "1000.000000",
  reserved: "0.000000",
  total: "1000.000000",
};

const adapterOf = (state: "open" | "closed" | "unknown"): SessionAdapter => ({
  session: () => ({
    state,
    reopensAt: state === "closed" ? REOPENS : null,
    closesAt: null,
  }),
});

function ticket(
  session?: SessionAdapter,
  position: Position | null = null,
  market: MarketInfo = MARKET,
): string {
  return renderToStaticMarkup(
    <OrderEntry
      market={market}
      mark={{ price: "22.000000", time: NOW }}
      now={NOW}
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
      session={session}
    />,
  );
}

function primaryButton(html: string): string {
  const match = html.match(/<button[^>]*h-12 w-full[^>]*>[^<]*<\/button>/);
  if (!match) throw new Error("no primary button");
  return match[0];
}

const LONG: Position = { market: MARKET.id, size: "2", entryPrice: "20.000000" };

describe("the ticket when no session state is available", () => {
  it("shows nothing about sessions", () => {
    const html = ticket();
    expect(html).not.toContain("Market closed");
    expect(html).not.toContain("Close position");
    expect(html).not.toContain("hours could not be read");
  });

  it("is the same as an adapter that has no state for the market", () => {
    expect(ticket({ session: () => null }, LONG)).toBe(ticket(undefined, LONG));
  });
});

describe("the ticket for a closed market", () => {
  it("says it is closed at the top, turns the button off and labels it", () => {
    const html = ticket(adapterOf("closed"));
    expect(html).toContain(`Market closed. Reopens ${opensAtText(REOPENS, NOW)}.`);
    expect(primaryButton(html)).toContain("Market closed");
    expect(primaryButton(html)).toMatch(/ disabled(=|>)/);
  });

  it("offers no Close position with nothing to close", () => {
    expect(ticket(adapterOf("closed"))).not.toContain("Close position");
  });

  it("offers Close position to a trader holding a position", () => {
    const html = ticket(adapterOf("closed"), LONG);
    expect(html).toContain("Close position");
    expect(html).toContain("Only an order that reduces your position can be placed.");
    expect(html.split("Market closed. Reopens").length).toBe(2);
  });
});

describe("the ticket for a market the list names closed", () => {
  const LISTED_CLOSED: MarketInfo = {
    ...MARKET,
    session: { open: false, nextChangeAtMs: REOPENS },
  };
  const WAITS = "waits for the opening too";

  it("stops every order while the exchange states no session of its own", () => {
    const html = ticket(undefined, LONG, LISTED_CLOSED);
    expect(html).toContain(WAITS);
    expect(html).not.toContain("Close position");
  });

  it("still stops every order while the exchange's session could not be read", () => {
    expect(ticket(adapterOf("unknown"), LONG, LISTED_CLOSED)).toContain(WAITS);
  });

  it("offers the closing order the exchange takes once the exchange says it is closed", () => {
    const html = ticket(adapterOf("closed"), LONG, LISTED_CLOSED);
    expect(html).not.toContain(WAITS);
    expect(html).toContain("Close position");
    expect(html).toContain("Only an order that reduces your position can be placed.");
  });
});

describe("the ticket for a market being closed for good", () => {
  const CLOSING: SessionAdapter = {
    session: () => ({ state: "closed", reopensAt: null, closesAt: null, windDownPrice: "21.500" }),
  };
  const LINE = "This market is being closed. Your position will be settled at 21.500.";

  it("says so in one plain line and offers no order ticket, with or without a position", () => {
    for (const html of [ticket(CLOSING), ticket(CLOSING, LONG)]) {
      expect(html).toContain(LINE);
      expect(html.split(LINE).length).toBe(2);
      expect(html).not.toContain("<button");
      expect(html).not.toContain("<input");
      expect(html).not.toContain("Order type");
    }
  });
});

describe("the ticket when the session is unknown or open", () => {
  it("does not stop an order for an unknown state, and does not say the market is open", () => {
    const html = ticket(adapterOf("unknown"));
    expect(html).toContain("hours could not be read");
    expect(primaryButton(html)).not.toContain("Market closed");
  });

  it("says nothing for an open market", () => {
    const html = ticket(adapterOf("open"));
    expect(html).not.toContain("Market closed");
    expect(html).not.toContain("hours could not be read");
  });
});
