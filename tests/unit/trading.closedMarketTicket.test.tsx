import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { OrderEntry } from "@/components/OrderEntry";
import { opensAtText } from "@/lib/market-data/session";
import type { MarketInfo } from "@/lib/market-data/types";
import type { Balance, Position } from "@/lib/trading/types";
import { marketOrdersBlock } from "@/lib/trading/sizing";

const NOW = new Date(2026, 11, 23, 10, 0).getTime();
const OPENS_AT = NOW + 4 * 3_600_000;

const GME: MarketInfo = {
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
  session: { open: false, nextChangeAtMs: OPENS_AT },
};

const FUNDED: Balance = {
  asset: "nUSD",
  available: "1000.000000",
  reserved: "0.000000",
  total: "1000.000000",
};

function ticket(
  market: MarketInfo,
  now = NOW,
  viewOnly = false,
  position: Position | null = null,
): string {
  return renderToStaticMarkup(
    <OrderEntry
      market={market}
      mark={{ price: "22.000000", time: now }}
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
      viewOnly={viewOnly}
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

describe("the ticket for a market outside its session", () => {
  it("turns the order button off and labels it Market closed", () => {
    const button = primaryButton(ticket(GME));
    expect(button).toContain("Market closed");
    expect(button).toMatch(/ disabled(=|>)/);
  });

  it("says in one status line that it is closed and when it opens", () => {
    const lines = statusLines(ticket(GME));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(opensAtText(OPENS_AT, NOW));
  });

  it("keeps the order button off for a trader holding a position, and says why", () => {
    const html = ticket(GME, NOW, false, { market: GME.id, size: "2", entryPrice: "20.000000" });
    expect(primaryButton(html)).toMatch(/ disabled(=|>)/);
    expect(statusLines(html).join(" ")).toContain("only closes your position");
  });

  it("takes orders again once the opening time comes", () => {
    const html = ticket(GME, OPENS_AT);
    expect(primaryButton(html)).not.toContain("Market closed");
    expect(statusLines(html).join(" ")).not.toContain(opensAtText(OPENS_AT, NOW));
  });

  it("is not closed for a market listed without a session", () => {
    expect(primaryButton(ticket({ ...GME, session: undefined }))).not.toContain("Market closed");
  });
});

describe("the ticket for a view-only market", () => {
  it("turns the order button off, labels it View only and says why", () => {
    const html = ticket({ ...GME, session: undefined }, NOW, true);
    const button = primaryButton(html);
    expect(button).toContain("View only");
    expect(button).toMatch(/ disabled(=|>)/);
    expect(statusLines(html)).toHaveLength(1);
  });
});

describe("what stops every order in a market", () => {
  it("is nothing for an open, tradable market", () => {
    expect(marketOrdersBlock({ viewOnly: false, session: { open: true }, now: NOW })).toBeNull();
  });

  it("tells a trader holding a position that closing it waits for the opening too", () => {
    const session = { open: false, opensAtMs: OPENS_AT } as const;
    const held = marketOrdersBlock({ viewOnly: false, session, now: NOW, holdsPosition: true });
    expect(held).toContain(opensAtText(OPENS_AT, NOW));
    expect(held).toContain("only closes your position");
    expect(held).not.toContain("—");
    const flat = marketOrdersBlock({ viewOnly: false, session, now: NOW, holdsPosition: false });
    expect(flat).not.toContain("only closes your position");
  });

  it("is the closed session, or the view-only listing, whichever applies", () => {
    expect(
      marketOrdersBlock({
        viewOnly: false,
        session: { open: false, opensAtMs: OPENS_AT },
        now: NOW,
      }),
    ).toContain(opensAtText(OPENS_AT, NOW));
    expect(marketOrdersBlock({ viewOnly: true, session: { open: true }, now: NOW })).not.toBeNull();
  });
});
