import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AccountDock } from "@/components/AccountDock";
import {
  IsolatedMarginLine,
  MarginDialogBody,
  marginAmountHint,
} from "@/components/IsolatedMargin";
import { MarginModeControl } from "@/components/MarginModeControl";
import { MarketContextBar } from "@/components/MarketContextBar";
import { OrderEntry } from "@/components/OrderEntry";
import {
  MARGIN_NOT_AVAILABLE,
  type IsolatedPositionState,
  type MarginAdapter,
  type MarketFundingState,
  type MarketMarginState,
} from "@/lib/trading/marginAdapter";
import type { MarketLimits, Position } from "@/lib/trading/types";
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
    expect(html).toContain("all four of your account&#x27;s slots are in use");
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
    expect(html).not.toContain("slots are in use");
    expect(html).not.toContain('disabled=""');
  });

  it("points the mode buttons at the reason they are locked, for a screen reader", () => {
    const html = control({ ...IDLE, holdsPosition: true });
    const describedBy = html.match(/role="group"[^>]*aria-describedby="([^"]+)"/)?.[1];
    expect(describedBy).toBeTruthy();
    expect(html).toMatch(new RegExp(`id="${describedBy}"[^>]*>The mode is locked`));
    expect(control(IDLE)).not.toContain("aria-describedby");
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
  initialMarginBps: 1000,
  openBids: "0",
  openAsks: "0",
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

  it("names the position on its margin button and gives it a 44px touch target below 900px wide", () => {
    const html = renderToStaticMarkup(
      <IsolatedMarginLine target={target} adapter={MARGIN_NOT_AVAILABLE} />,
    );
    const button = html.match(/<button[^>]*>Add or remove margin<\/button>/)?.[0] ?? "";
    expect(button).toContain('aria-label="Add or remove margin on SOL perpetual"');
    expect(button).toContain("max-[899px]:min-h-11");
  });

  it("gives the add and remove choice a 44px touch target below 900px wide", () => {
    const html = renderToStaticMarkup(
      <MarginDialogBody
        target={target}
        adapter={MARGIN_NOT_AVAILABLE}
        onDone={() => {}}
        titleId="t"
      />,
    );
    const choice = html.match(/aria-label="Add or remove".*?<\/div>/)?.[0] ?? "";
    const buttons = choice.match(/<button[^>]*>/g) ?? [];
    expect(buttons).toHaveLength(2);
    for (const button of buttons) expect(button).toContain("max-[899px]:h-11");
  });

  it("says plainly when no margin can be taken out, and what each direction draws on", () => {
    expect(
      marginAmountHint({
        direction: "remove",
        maxRemovable: 0n,
        available: null,
        quoteSymbol: "USDC",
      }),
    ).toBe("Nothing can be taken out now. The position needs all of its margin to stay open.");
    expect(
      marginAmountHint({
        direction: "remove",
        maxRemovable: 12_500_000_000n,
        available: null,
        quoteSymbol: "USDC",
      }),
    ).toBe(
      "You can take out up to 12.50 USDC. The position keeps the margin it needs to stay open.",
    );
    expect(
      marginAmountHint({
        direction: "remove",
        maxRemovable: null,
        available: null,
        quoteSymbol: "USDC",
      }),
    ).toBe("The most you can take out is unavailable without a price.");
    expect(
      marginAmountHint({
        direction: "add",
        maxRemovable: null,
        available: 50_000_000_000n,
        quoteSymbol: "USDC",
      }),
    ).toBe("You have 50.00 USDC free.");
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
    expect(html).toContain("Liquidation price now (est.)");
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

  it("judges an isolated position by its own margin, never by the whole account's room", () => {
    const held: Position = { ...POSITION, quote: "-1500", maintenanceMarginBps: 500 };
    const wellFunded = (margin: MarginAdapter) =>
      renderToStaticMarkup(
        <AccountDock
          tab="positions"
          onTabChange={() => {}}
          positions={[held]}
          openOrders={[]}
          ownFills={[]}
          balances={[]}
          collateral={{ asset: "nUSD", available: "50", reserved: "0", total: "100000" }}
          marketSettings={(id) => (id === SOL.id ? SOL : undefined)}
          marksByMarket={{ [SOL.id]: { price: "127.000000", time: NOW } }}
          now={NOW}
          hasWallet
          quoteSymbol="nUSD"
          onTransfer={null}
          onClosePosition={() => {}}
          onReducePosition={() => {}}
          onCancelOrder={null}
          cancellingOrderIds={new Set()}
          limits={new Map([[SOL.id, LIMITS]])}
          margin={margin}
        />,
      );
    expect(wellFunded(MARGIN_NOT_AVAILABLE)).toContain("liquidates this account");
    const near = wellFunded(adapterWith({ position: () => ISOLATED }));
    expect(near).toContain("A move of 0.53% against you liquidates this position.");
    expect(near).toContain("This position is close to liquidation. Add margin or reduce it.");
    expect(near).not.toContain("liquidates this account");
    expect(near).not.toContain("already survives");
    expect(near).toContain("18.1x");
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

function ticket(compact: boolean): string {
  return renderToStaticMarkup(
    <OrderEntry
      market={SOL}
      mark={{ price: "150.000000", time: NOW }}
      now={NOW}
      hasWallet
      walletReady
      walletLocked={false}
      balances={{}}
      collateral={{ asset: "nUSD", available: "100", reserved: "0", total: "100" }}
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
      compact={compact}
      margin={adapterWith({ funding: () => FUNDING })}
    />,
  );
}

describe("funding on the phone ticket", () => {
  it("is on the phone ticket only, since a phone shows no market header", () => {
    expect(ticket(true)).toContain(
      "Funding: last 0.0125% per hour, next in 12 minutes. Longs pay shorts.",
    );
    expect(ticket(false)).not.toContain("Funding: last");
  });
});
