import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { OrderEntry } from "@/components/OrderEntry";
import type { MarketInfo } from "@/lib/market-data/types";
import type { Balance, MarketLimits } from "@/lib/trading/types";

const NOW = 1_800_000_000_000;

const SOL: MarketInfo = {
  id: "NSOL-PERP",
  kind: "perp",
  base: "SOL",
  quote: "USDC",
  tickSize: "0.010000",
  lotSize: "0.001000",
  maxLeverage: 5,
  markPrice: "150.000000",
  markPriceUpdatedAtMs: NOW,
  change24hPercent: 0,
  volume24h: "0",
  openInterest: "0",
};

const LIMITS: MarketLimits = {
  imBps: 2000,
  mmBps: 1000,
  takerFeeBps: 5,
  bandBps: 500,
  minSize: "0.001000",
  minNotional: "1.000000",
  positionCap: "100.000000",
  maxOpenOrders: 10,
};

const EMPTY: Balance = { asset: "USDC", available: "0.000000", reserved: "0.000000", total: "0" };
const FUNDED: Balance = { ...EMPTY, available: "100.000000", total: "100.000000" };

function ticket(collateral: Balance, onRequestDeposit: (() => void) | null): string {
  return renderToStaticMarkup(
    <OrderEntry
      market={SOL}
      mark={{ price: "150.000000", time: NOW }}
      now={NOW}
      hasWallet
      walletReady
      walletLocked={false}
      balances={{}}
      collateral={collateral}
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
      quoteSymbol="USDC"
      placeOrder={async () => {
        throw new Error("unused");
      }}
      onOrderPlaced={() => {}}
      onTransferToSpot={null}
      supportsGoodFor
      placeOrderPending={false}
      ownerAddress="owner"
      gate={null}
      makersListed={false}
      limits={LIMITS}
      onRequestDeposit={onRequestDeposit}
    />,
  );
}

function primaryButton(html: string): string {
  const match = html.match(/<button[^>]*h-12 w-full[^>]*>[^<]*<\/button>/);
  if (!match) throw new Error("no primary button");
  return match[0];
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the ticket with no funds on mainnet", () => {
  it("turns the primary button into an enabled Deposit USDC action when deposits are open", () => {
    vi.stubEnv("NEXT_PUBLIC_NETWORK", "mainnet");
    const button = primaryButton(ticket(EMPTY, () => {}));
    expect(button).toContain("Deposit USDC");
    expect(button).not.toMatch(/ disabled(=|>)/);
  });

  it("keeps the order button off while deposits are not open", () => {
    vi.stubEnv("NEXT_PUBLIC_NETWORK", "mainnet");
    const button = primaryButton(ticket(EMPTY, null));
    expect(button).not.toContain("Deposit USDC");
    expect(button).toMatch(/ disabled(=|>)/);
  });

  it("offers no deposit once the account holds funds", () => {
    vi.stubEnv("NEXT_PUBLIC_NETWORK", "mainnet");
    expect(primaryButton(ticket(FUNDED, () => {}))).not.toContain("Deposit USDC");
  });
});
