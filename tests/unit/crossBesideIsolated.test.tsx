import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AccountDock, type Tab } from "@/components/AccountDock";
import { MARGIN_NOT_AVAILABLE, type MarginAdapter } from "@/lib/trading/marginAdapter";
import type { Balance, MarketLimits, Position } from "@/lib/trading/types";
import { solPerp } from "./support/marketFixtures";

const NOW = 1_800_000_000_000;

const SOL = solPerp({ maxLeverage: 10, markPriceUpdatedAtMs: NOW });
const ETH = solPerp({ id: "NETH-PERP", base: "ETH", maxLeverage: 10, markPriceUpdatedAtMs: NOW });

const LIMITS: MarketLimits = {
  imBps: 1000,
  mmBps: 500,
  takerFeeBps: 5,
  liqPenaltyBps: 100,
  bandBps: 500,
  minSize: "0.001",
  minNotional: "1",
  positionCap: "1000",
  maxOpenOrders: 32,
};

/** Cross: long 10 SOL bought for 1,000 nUSD. */
const SOL_LONG: Position = {
  market: SOL.id,
  size: "10.000",
  sizeDecimals: 3,
  entryPrice: "100",
  quote: "-1000",
  maintenanceMarginBps: 500,
};

/** Isolated: short 1 ETH sold for 2,000 nUSD, with 400 nUSD of its own margin. */
const ETH_SHORT: Position = {
  market: ETH.id,
  size: "-1.000",
  sizeDecimals: 3,
  entryPrice: "2000",
  quote: "2000",
  maintenanceMarginBps: 500,
};

const COLLATERAL: Balance = { asset: "nUSD", available: "0", reserved: "0", total: "200" };

const ETH_ISOLATED: MarginAdapter = {
  ...MARGIN_NOT_AVAILABLE,
  position: (market) =>
    market === ETH.id
      ? {
          mode: "isolated",
          bucketMargin: "400",
          size: "-1.000",
          quote: "2000",
          maintenanceBps: 500,
        }
      : null,
};

function dock(sol: string, eth: string, tab: Tab, margin: MarginAdapter = ETH_ISOLATED): string {
  return renderToStaticMarkup(
    <AccountDock
      tab={tab}
      onTabChange={() => {}}
      positions={[SOL_LONG, ETH_SHORT]}
      openOrders={[]}
      ownFills={[]}
      balances={[]}
      collateral={COLLATERAL}
      marketSettings={(id) => [SOL, ETH].find((market) => market.id === id)}
      marksByMarket={{
        [SOL.id]: { price: sol, time: NOW },
        [ETH.id]: { price: eth, time: NOW },
      }}
      now={NOW}
      hasWallet
      quoteSymbol="nUSD"
      onTransfer={null}
      onClosePosition={() => {}}
      onReducePosition={() => {}}
      onCancelOrder={null}
      cancellingOrderIds={new Set()}
      limits={
        new Map([
          [SOL.id, LIMITS],
          [ETH.id, LIMITS],
        ])
      }
      margin={margin}
    />,
  );
}

/** The card of `market` in the positions list. */
function card(html: string, market: "SOL" | "ETH"): string {
  const cards = html.split("<li ").slice(1);
  const found = cards.find((item) => item.includes(`${market}-PERP`));
  if (!found) throw new Error(`no ${market} card`);
  return found;
}

const CASES = [
  {
    name: "cross in profit, isolated in profit",
    sol: "110",
    eth: "1800",
    move: "23.44%",
    solLeverage: "3.7x",
    ethLeverage: "3.0x",
    survives: true,
  },
  {
    name: "cross in profit, isolated in loss",
    sol: "110",
    eth: "2200",
    move: "23.44%",
    solLeverage: "3.7x",
    ethLeverage: "11.0x",
    survives: true,
  },
  {
    name: "cross in loss, isolated in profit",
    sol: "90",
    eth: "1800",
    move: "6.43%",
    solLeverage: "9.0x",
    ethLeverage: "3.0x",
    survives: false,
  },
  {
    name: "cross in loss, isolated in loss",
    sol: "90",
    eth: "2200",
    move: "6.43%",
    solLeverage: "9.0x",
    ethLeverage: "11.0x",
    survives: false,
  },
] as const;

describe("a cross position's card beside an isolated position", () => {
  for (const at of CASES) {
    it(`shows figures from cross equity alone: ${at.name}`, () => {
      const sol = card(dock(at.sol, at.eth, "positions"), "SOL");
      expect(sol).toContain(`A move of ${at.move} against you liquidates this account.`);
      expect(sol).toContain(">84.21<");
      expect(sol).toContain(`${at.solLeverage} of 10x max`);
      if (at.survives) {
        expect(sol).toContain("Your account already survives a 10% move against this position.");
      } else {
        expect(sol).toContain("Reduce to survive a 10% move");
      }
    });

    it(`gives the isolated card its own leverage: ${at.name}`, () => {
      const eth = card(dock(at.sol, at.eth, "positions"), "ETH");
      expect(eth).toContain(`${at.ethLeverage} of 10x max`);
      expect(eth).toContain("2,285.71");
    });

    it(`gives the Margin tab the cross leverage and each position's own line: ${at.name}`, () => {
      const html = dock(at.sol, at.eth, "margin");
      expect(html).toMatch(new RegExp(`Account leverage <span[^>]*>${at.solLeverage}<`));
      const rows = html.split("<tr ").slice(1);
      expect(rows.find((row) => row.includes("SOL-PERP"))).toContain(">84.21<");
      expect(rows.find((row) => row.includes("ETH-PERP"))).toContain(">2,285.71<");
    });
  }

  it("shows no account leverage when every position is isolated", () => {
    const onlyIsolated = renderToStaticMarkup(
      <AccountDock
        tab="margin"
        onTabChange={() => {}}
        positions={[ETH_SHORT]}
        openOrders={[]}
        ownFills={[]}
        balances={[]}
        collateral={COLLATERAL}
        marketSettings={(id) => (id === ETH.id ? ETH : undefined)}
        marksByMarket={{ [ETH.id]: { price: "1800", time: NOW } }}
        now={NOW}
        hasWallet
        quoteSymbol="nUSD"
        onTransfer={null}
        onClosePosition={() => {}}
        onReducePosition={() => {}}
        onCancelOrder={null}
        cancellingOrderIds={new Set()}
        limits={new Map([[ETH.id, LIMITS]])}
        margin={ETH_ISOLATED}
      />,
    );
    expect(onlyIsolated).not.toContain("Account leverage");
    expect(onlyIsolated).toContain(">2,285.71<");
  });
});

describe("a card with every position in cross margin", () => {
  it("still shares one equity across both positions", () => {
    // Equity 200 + 100 + 200 = 500: SOL at 1,100 is 2.2x, the account at 2,900 is 5.8x.
    const positions = dock("110", "1800", "positions", MARGIN_NOT_AVAILABLE);
    expect(card(positions, "SOL")).toContain("2.2x of 10x max");
    expect(card(positions, "SOL")).toContain(">72.63<");
    expect(card(positions, "ETH")).toContain("3.6x of 10x max");
    const margin = dock("110", "1800", "margin", MARGIN_NOT_AVAILABLE);
    expect(margin).toMatch(/Account leverage <span[^>]*>5\.8x</);
  });
});
