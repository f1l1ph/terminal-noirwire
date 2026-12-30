import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AccountDock, type Tab } from "@/components/AccountDock";
import { SafeCutAction } from "@/components/LiquidationHelp";
import { reduceOnlyPrefill } from "@/components/OrderEntry";
import { ExchangeLayoutProvider } from "@/components/UpgradePause";
import { createPersistedStore } from "@/lib/layout/persistedStore";
import { DEFAULT_SAFE_MOVE, loadSafeMove, saveSafeMove } from "@/lib/layout/safeMove";
import type { ExchangeLayout } from "@/lib/rollup/layout";
import {
  CLOSE_TO_LIQUIDATION,
  FUNDING_NOTE,
  ISOLATED_LEFT_OUT,
  ROOM_BASIS,
  UNPRICED_NOTE,
} from "@/lib/trading/liquidationCopy";
import { MARGIN_NOT_AVAILABLE, type MarginAdapter } from "@/lib/trading/marginAdapter";
import { positionSafeCut } from "@/lib/trading/positionRisk";
import type { Balance, MarketLimits, Position } from "@/lib/trading/types";
import { solPerp } from "./support/marketFixtures";

const NOW = 1_800_000_000_000;

const SOL = solPerp({ maxLeverage: 10, markPriceUpdatedAtMs: NOW });

const LIMITS: MarketLimits = {
  imBps: 1000,
  mmBps: 500,
  takerFeeBps: 5,
  liqPenaltyBps: 200,
  bandBps: 400,
  minSize: "0.001",
  minNotional: "1",
  positionCap: "1000",
  maxOpenOrders: 32,
};

/** Long 10 SOL bought for 1,500 nUSD, at a mark of 150. */
const LONG: Position = {
  market: SOL.id,
  size: "10.000",
  sizeDecimals: 3,
  entryPrice: "150.000000",
  quote: "-1500.000000",
  maintenanceMarginBps: 500,
};

function collateralOf(total: string): Balance {
  return { asset: "nUSD", available: total, reserved: "0", total };
}

interface DockProps {
  collateral: string;
  position?: Position;
  tab?: Tab;
  limits?: MarketLimits;
}

function dock(props: DockProps): string {
  return renderToStaticMarkup(dockElement(props));
}

function dockElement({ collateral, position = LONG, tab = "positions", limits = LIMITS }: DockProps) {
  return (
    <AccountDock
      tab={tab}
      onTabChange={() => {}}
      positions={[position]}
      openOrders={[]}
      ownFills={[]}
      balances={[]}
      collateral={collateralOf(collateral)}
      marketSettings={(id) => (id === SOL.id ? SOL : undefined)}
      marksByMarket={{ [SOL.id]: { price: "150.000000", time: NOW } }}
      now={NOW}
      hasWallet
      quoteSymbol="nUSD"
      onTransfer={null}
      onClosePosition={() => {}}
      onReducePosition={() => {}}
      onCancelOrder={null}
      cancellingOrderIds={new Set()}
      limits={new Map([[SOL.id, limits]])}
    />
  );
}

const count = (html: string, text: string) => html.split(text).length - 1;

describe("room before liquidation", () => {
  it("states what the account can lose, less the closing fee, with the penalty on its own line, on the positions list and the Margin tab", () => {
    // Equity 500, maintenance 75, closing fee 0.75; penalty up to 30.01.
    const sentence = "You can lose about 424.25 nUSD more before liquidation.";
    const penalty = "A liquidation also takes a penalty of up to 30.01 nUSD.";
    expect(dock({ collateral: "500" })).toContain(sentence);
    expect(dock({ collateral: "500" })).toContain(penalty);
    const margin = dock({ collateral: "500", tab: "margin" });
    expect(margin).toContain(sentence);
    expect(margin).toContain(penalty);
    expect(margin).toContain(FUNDING_NOTE);
    expect(margin).not.toContain(CLOSE_TO_LIQUIDATION);
  });

  it("warns on the account line under 20% of maintenance margin, and the card keeps the colour without repeating it", () => {
    const html = dock({ collateral: "90" });
    expect(html).toContain("You can lose about 14.25 nUSD more before liquidation.");
    expect(count(html, CLOSE_TO_LIQUIDATION)).toBe(1);
    expect(html).toContain(
      `role="status" class="text-warning text-[12px]">${CLOSE_TO_LIQUIDATION}`,
    );
    expect(html).toMatch(/class="text-warning text-\[12px\]"[^>]*><span[^>]*>A move of/);
  });

  it("turns to danger under 5% of maintenance margin", () => {
    const html = dock({ collateral: "78" });
    expect(html).toContain("You can lose about 2.25 nUSD more before liquidation.");
    expect(count(html, CLOSE_TO_LIQUIDATION)).toBe(1);
    expect(html).toContain(`role="alert" class="text-danger text-[12px]">${CLOSE_TO_LIQUIDATION}`);
    expect(html).toMatch(/class="text-danger text-\[12px\]"[^>]*><span[^>]*>A move of/);
  });

  it("says there is no room left once the closing fee is counted, and that the account can be liquidated below its line", () => {
    const thin = dock({ collateral: "75.5" });
    expect(thin).toContain("No room left before liquidation once closing fees are counted.");
    expect(thin).not.toContain("can be liquidated now");
    const below = dock({ collateral: "70" });
    expect(below).toContain("This account can be liquidated now.");
    expect(below).toContain("Add funds or reduce a position.");
  });

  it("is unavailable until the market's liquidation penalty has been read", () => {
    const html = dock({ collateral: "500", limits: { ...LIMITS, liqPenaltyBps: undefined } });
    expect(html).toContain("Room before liquidation");
    expect(html).toContain("Unavailable");
    expect(html).not.toContain("You can lose");
  });

  it("is not shown where the account does not carry the program's figures", () => {
    const devPosition: Position = { market: SOL.id, size: "10.000", entryPrice: "150.000000" };
    const html = dock({ collateral: "500", position: devPosition });
    expect(html).not.toContain("before liquidation");
    expect(html).not.toContain("against you liquidates");
    expect(html).not.toContain("Reduce to survive");
  });

  it("says on the next layout that a position without a live price counts against the account at a worse price, its profit left out", () => {
    const onLayout = (layout: ExchangeLayout) =>
      renderToStaticMarkup(
        <ExchangeLayoutProvider layout={layout}>
          {dockElement({ collateral: "500", tab: "margin" })}
        </ExchangeLayoutProvider>,
      );
    const next = onLayout("next");
    expect(next).toContain(UNPRICED_NOTE);
    expect(next).toContain(`title="${ROOM_BASIS} ${UNPRICED_NOTE}"`);
    const current = onLayout("current");
    expect(current).not.toContain(UNPRICED_NOTE);
    expect(current).toContain(`title="${ROOM_BASIS}"`);
  });
});

describe("room before liquidation beside isolated positions", () => {
  const ETH = solPerp({
    id: "NETH-PERP",
    base: "ETH",
    maxLeverage: 10,
    markPrice: "3000.000000",
    markPriceUpdatedAtMs: NOW,
  });
  /** Short 2 ETH sold for 6,000 nUSD, at a mark of 3,000, with 900 nUSD of its own margin. */
  const ETH_SHORT: Position = {
    market: ETH.id,
    size: "-2.000",
    sizeDecimals: 3,
    entryPrice: "3000.000000",
    quote: "6000.000000",
    maintenanceMarginBps: 500,
  };
  const ISOLATED_ETH: MarginAdapter = {
    ...MARGIN_NOT_AVAILABLE,
    position: (market) =>
      market === ETH.id
        ? {
            mode: "isolated",
            bucketMargin: "900",
            size: ETH_SHORT.size,
            quote: ETH_SHORT.quote!,
            maintenanceBps: 500,
          }
        : null,
  };

  const twoMarkets = (positions: Position[], margin: MarginAdapter, tab: Tab = "positions") =>
    renderToStaticMarkup(
      <AccountDock
        tab={tab}
        onTabChange={() => {}}
        positions={positions}
        openOrders={[]}
        ownFills={[]}
        balances={[]}
        collateral={collateralOf("500")}
        marketSettings={(id) => [SOL, ETH].find((market) => market.id === id)}
        marksByMarket={{
          [SOL.id]: { price: "150.000000", time: NOW },
          [ETH.id]: { price: "3000.000000", time: NOW },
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

  it("counts the ETH short against the account while it is cross", () => {
    // Maintenance 75 + 300, closing fees 0.75 + 3; penalty up to 30.01 + 120.002.
    const html = twoMarkets([LONG, ETH_SHORT], MARGIN_NOT_AVAILABLE);
    expect(html).toContain("You can lose about 121.25 nUSD more before liquidation.");
    expect(html).toContain("A liquidation also takes a penalty of up to 150.02 nUSD.");
    expect(html).not.toContain(ISOLATED_LEFT_OUT);
  });

  it("counts only the cross side, and says the isolated positions are left out, on the list and the Margin tab", () => {
    for (const tab of ["positions", "margin"] as const) {
      const html = twoMarkets([LONG, ETH_SHORT], ISOLATED_ETH, tab);
      expect(html, tab).toContain("You can lose about 424.25 nUSD more before liquidation.");
      expect(html, tab).toContain("A liquidation also takes a penalty of up to 30.01 nUSD.");
      expect(count(html, ISOLATED_LEFT_OUT), tab).toBe(1);
    }
  });

  it("reads an isolated market from its margin mode alone, before its own margin has been read", () => {
    const modeOnly: MarginAdapter = {
      ...MARGIN_NOT_AVAILABLE,
      marketMargin: (market) => ({
        mode: market === ETH.id ? "isolated" : "cross",
        holdsPosition: true,
        hasRestingOrder: false,
        hasExit: false,
        freeDirectSlots: 2,
      }),
    };
    const html = twoMarkets([LONG, ETH_SHORT], modeOnly);
    expect(html).toContain("You can lose about 424.25 nUSD more before liquidation.");
    expect(html).toContain(ISOLATED_LEFT_OUT);
  });

  it("shows no account line when every position is isolated, since each risks only its own margin", () => {
    for (const tab of ["positions", "margin"] as const) {
      const html = twoMarkets([ETH_SHORT], ISOLATED_ETH, tab);
      expect(html, tab).not.toContain("before liquidation");
      expect(html, tab).not.toContain("A liquidation also takes");
    }
  });
});

describe("a position card's move to liquidation", () => {
  it("states the move in this market alone that liquidates the account, with its assumption", () => {
    const html = dock({ collateral: "500" });
    // The exact move is 29.8246%: the figure is cut down, never rounded up.
    expect(html).toContain("A move of 29.82% against you liquidates this account.");
    expect(html).toContain("This assumes the prices in your other markets do not move.");
  });

  it("says less than 0.01% when the account is closer to its line than that", () => {
    const html = dock({ collateral: "75.000001" });
    expect(html).toContain("Less than 0.01% against you liquidates this account.");
    expect(html).not.toContain("A move of");
  });

  it("says when no move in this market alone can liquidate the account", () => {
    expect(dock({ collateral: "1500" })).toContain(
      "No move in this market alone liquidates this account.",
    );
  });

  it("says when the account has reached its line", () => {
    expect(dock({ collateral: "70" })).toContain("This account has reached its liquidation line.");
  });
});

describe("the Margin tab's table", () => {
  it("keeps a gap after its market and margin columns so a narrow window cannot run them together", () => {
    const html = dock({ collateral: "500", tab: "margin" });
    expect(html).toContain('<th class="pr-3 font-normal">Market</th>');
    expect(html).toContain('<td class="py-1.5 pr-3">SOL-PERP</td>');
    expect(html).toMatch(/<td class="pr-3">[\d,.]+ nUSD<\/td>/);
  });
});

describe("cut to a safe size", () => {
  it("offers the reduce-only cut when the position would not survive the chosen move", () => {
    const html = dock({ collateral: "116" });
    expect(html).toContain("Reduce to survive a 10% move");
    expect(html).toContain('aria-pressed="true"');
    expect(html).not.toContain("already survives");
  });

  it("is absent, and the card says so, when the position already survives", () => {
    const html = dock({ collateral: "500" });
    expect(html).not.toContain("Reduce to survive");
    expect(html).toContain("Your account already survives a 10% move against this position.");
  });

  it("fills in a reduce-only order of the cut on the closing side, and sends nothing", () => {
    const cut = positionSafeCut([LONG], "116", () => "150.000000", SOL.id, 10, LIMITS, SOL);
    // Keeps 5.317 SOL: at 135, 116 less the cut's fee still covers a loss of 15 and maintenance of 6.75 per SOL kept.
    expect(cut).toEqual({ kind: "cut", size: "4.683" });
    if (cut.kind !== "cut") throw new Error("expected a cut");
    const onReduceBy = vi.fn();
    const button = SafeCutAction({ cut, percent: 10, onReduceBy });
    (button as { props: { onClick: () => void } }).props.onClick();
    expect(onReduceBy).toHaveBeenCalledWith(cut.size);
    expect(reduceOnlyPrefill(LONG, false, 7, cut.size)).toEqual({
      market: SOL.id,
      side: "sell",
      size: cut.size,
      reduceOnly: true,
      submit: false,
      requestId: 7,
    });
    const short = { ...LONG, size: "-10.000" };
    expect(reduceOnlyPrefill(short, false, 8, "1.5")).toMatchObject({ side: "buy", size: "1.5" });
    expect(reduceOnlyPrefill(short, true, 9)).toMatchObject({ size: "10.000", submit: true });
  });
});

describe("the chosen move", () => {
  const storage = (raw: string | null) => ({ getItem: () => raw, setItem: vi.fn() });

  it("is one of the three presets, 10 until chosen", () => {
    expect(loadSafeMove(storage("20"))).toBe(20);
    expect(loadSafeMove(storage("15"))).toBe(10);
    expect(loadSafeMove(null)).toBe(10);
  });

  it("is written back as chosen", () => {
    const written = storage(null);
    saveSafeMove(written, 5);
    expect(written.setItem).toHaveBeenCalledWith("noirwire-terminal-safe-move", "5");
  });

  it("is read from and written to the storage its store is given", () => {
    const kept = storage("5");
    const store = createPersistedStore({
      load: loadSafeMove,
      save: saveSafeMove,
      fallback: DEFAULT_SAFE_MOVE,
      storage: () => kept,
    });
    expect(store.read()).toBe(5);
    store.write(20);
    expect(kept.setItem).toHaveBeenCalledWith("noirwire-terminal-safe-move", "20");
  });
});
