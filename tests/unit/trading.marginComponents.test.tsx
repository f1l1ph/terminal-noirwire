import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AccountDock } from "@/components/AccountDock";
import { IsolatedMarginLine, MarginDialogBody } from "@/components/IsolatedMargin";
import { MarginModeControl } from "@/components/MarginModeControl";
import { MarketContextBar } from "@/components/MarketContextBar";
import {
  MARGIN_NOT_AVAILABLE,
  type IsolatedPositionState,
  type MarginAdapter,
  type MarketFundingState,
  type MarketMarginState,
} from "@/lib/trading/marginAdapter";
import type { Position } from "@/lib/trading/types";
import { solPerp } from "./support/marketFixtures";

const NOW = 1_800_000_000_000;
const SOL = solPerp({ markPriceUpdatedAtMs: NOW });

const IDLE: MarketMarginState = {
  mode: "cross",
  holdsPosition: false,
  hasRestingOrder: false,
  hasExit: false,
  freeDirectSlots: 2,
};

const ISOLATED: IsolatedPositionState = {
  mode: "isolated",
  size: "10",
  quote: "-1500",
  bucketMargin: "300",
  maintenanceBps: 500,
};

const FUNDING: MarketFundingState = {
  ratePerHourPpm: 125,
  nextStepAtMs: NOW + 12 * 60_000,
  sessionOpen: true,
};

function adapterWith(parts: Partial<MarginAdapter>): MarginAdapter {
  return { ...MARGIN_NOT_AVAILABLE, ...parts };
}

const control = (state: MarketMarginState | null) =>
  renderToStaticMarkup(
    <MarginModeControl market={SOL.id} state={state} adapter={MARGIN_NOT_AVAILABLE} />,
  );

describe("margin mode control", () => {
  it("renders nothing where margin modes are not available", () => {
    expect(control(null)).toBe("");
  });

  it("shows both modes, the current one pressed, and what each means", () => {
    const html = control(IDLE);
    expect(html).toMatch(/aria-pressed="true"[^>]*>Cross</);
    expect(html).toMatch(/aria-pressed="false"[^>]*>Isolated</);
    expect(html).toContain("Cross: your whole account backs every position");
    expect(html).toContain("Isolated: each position gets its own margin");
    expect(html).not.toContain('disabled=""');
    expect(html).not.toContain('role="status"');
  });

  it("locks the other mode and says why", () => {
    const html = control({ ...IDLE, holdsPosition: true, hasExit: true });
    expect(html).toContain("The mode is locked because you hold a position here and");
    expect(html).toContain("take profit or stop loss");
    expect(html).toMatch(/disabled=""[^>]*>Isolated</);
  });

  it("disables Isolated and says so when no direct slot is free", () => {
    const html = control({ ...IDLE, freeDirectSlots: 0 });
    expect(html).toContain("none is free");
    expect(html).toMatch(/disabled=""[^>]*>Isolated</);
    expect(html).not.toMatch(/disabled=""[^>]*>Cross</);
  });

  it("gives both mode buttons a 44px touch target below 900px wide, like the ticket's other controls", () => {
    const buttons = control(IDLE).match(/<button[^>]*>/g) ?? [];
    expect(buttons).toHaveLength(2);
    for (const button of buttons) {
      expect(button).toContain("h-8");
      expect(button).toContain("max-[899px]:h-11");
    }
  });

  it("keeps an isolated market's Cross choice open when no slot is free", () => {
    const html = control({ ...IDLE, mode: "isolated", freeDirectSlots: 0 });
    expect(html).not.toContain("none is free");
    expect(html).not.toContain('disabled=""');
  });
});

const target = {
  market: SOL.id,
  name: "SOL perpetual",
  position: ISOLATED,
  mark: "150",
  tickSize: "0.01",
  priceDecimals: 2,
  quoteSymbol: "nUSD",
  available: "50",
};

describe("isolated margin line and dialog", () => {
  it("states the loss limit and offers the dialog", () => {
    const html = renderToStaticMarkup(
      <IsolatedMarginLine target={target} adapter={MARGIN_NOT_AVAILABLE} />,
    );
    expect(html).toContain("Isolated");
    expect(html).toContain("The most you can lose on this position is its margin, 300.00 nUSD.");
    expect(html).toContain("Add or remove margin");
  });

  it("shows the liquidation price now, what can be taken out and what is free", () => {
    const html = renderToStaticMarkup(
      <MarginDialogBody
        target={target}
        adapter={MARGIN_NOT_AVAILABLE}
        onDone={() => {}}
        titleId="t"
      />,
    );
    expect(html).toContain("Margin for SOL perpetual");
    expect(html).toContain("Liquidation now (est.)");
    expect(html).toContain("126.32 nUSD");
    expect(html).toContain("Enter an amount");
    expect(html).toContain("You have 50.00 nUSD free.");
    expect(html).toMatch(/disabled=""[^>]*>Add margin</);
  });
});

const POSITION: Position = { market: SOL.id, size: "10.000", entryPrice: "150" };

function dock(margin?: MarginAdapter): string {
  return renderToStaticMarkup(
    <AccountDock
      tab="positions"
      onTabChange={() => {}}
      positions={[POSITION]}
      openOrders={[]}
      ownFills={[]}
      balances={[]}
      collateral={{ asset: "nUSD", available: "50", reserved: "0", total: "1000" }}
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
      margin={margin}
    />,
  );
}

describe("position row", () => {
  it("shows nothing about margin or funding with the default adapter", () => {
    const html = dock();
    expect(html).not.toContain("Isolated");
    expect(html).not.toContain("per hour");
    expect(html).not.toContain("Add or remove margin");
    expect(html).toBe(dock(MARGIN_NOT_AVAILABLE));
  });

  it("shows an isolated position's own margin, liquidation price and funding it pays", () => {
    const html = dock(adapterWith({ position: () => ISOLATED, funding: () => FUNDING }));
    expect(html).toContain("Add or remove margin");
    expect(html).toContain("126.32");
    expect(html).toContain("Longs pay shorts. At the last rate, you pay about 0.19 nUSD per hour");
  });

  it("shows the funding a short receives, and a closed session's pause", () => {
    const short: Position = { ...POSITION, size: "-10.000" };
    const receiving = renderToStaticMarkup(
      <AccountDock
        tab="positions"
        onTabChange={() => {}}
        positions={[short]}
        openOrders={[]}
        ownFills={[]}
        balances={[]}
        collateral={null}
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
        margin={adapterWith({ funding: () => FUNDING })}
      />,
    );
    expect(receiving).toContain(
      "Longs pay shorts. At the last rate, you receive about 0.18 nUSD per hour",
    );
    expect(receiving).not.toContain("Add or remove margin");
    const closed = dock(adapterWith({ funding: () => ({ ...FUNDING, sessionOpen: false }) }));
    expect(closed).toContain("Funding is paused while this market is closed");
  });
});

function bar(margin?: MarginAdapter): string {
  return renderToStaticMarkup(
    <MarketContextBar
      market={SOL}
      mark={{ price: "150.000000", time: NOW }}
      now={NOW}
      quoteSymbol="nUSD"
      markets={[SOL]}
      onSelectMarket={() => {}}
      margin={margin}
    />,
  );
}

describe("market header funding", () => {
  it("shows nothing new by default", () => {
    expect(bar()).not.toContain("Funding rate");
  });

  it("shows the rate with a countdown, and the pause while closed", () => {
    const open = bar(adapterWith({ funding: () => FUNDING }));
    expect(open).toContain("Funding rate");
    expect(open).toContain("0.0125% per hour, next in 12 minutes");
    expect(open).toContain("Longs pay shorts");
    const closed = bar(adapterWith({ funding: () => ({ ...FUNDING, sessionOpen: false }) }));
    expect(closed).toContain("Paused, market closed");
  });
});
