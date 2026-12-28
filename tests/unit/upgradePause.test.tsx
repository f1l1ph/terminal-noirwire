import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { AccountDock, type Tab } from "@/components/AccountDock";
import type { PositionTriggerControls } from "@/components/hooks/usePositionTriggers";
import { MarginDialogBody } from "@/components/IsolatedMargin";
import { MarginModeControl } from "@/components/MarginModeControl";
import { OrderEntry } from "@/components/OrderEntry";
import { TransferControl } from "@/components/TransferControl";
import { ExchangeLayoutProvider } from "@/components/UpgradePause";
import { WitnessRail } from "@/components/WitnessRail";
import { MOVING_NOTICE, MOVING_PAUSED, type ExchangeLayout } from "@/lib/rollup/layout";
import {
  MARGIN_NOT_AVAILABLE,
  type IsolatedPositionState,
  type MarginAdapter,
  type MarketMarginState,
} from "@/lib/trading/marginAdapter";
import type { Balance, OpenOrder, Position } from "@/lib/trading/types";
import { solPerp } from "./support/marketFixtures";

const NOW = 1_800_000_000_000;
const SOL = solPerp({ maxLeverage: 10, markPriceUpdatedAtMs: NOW });
const ETH = solPerp({
  id: "NETH-PERP",
  base: "ETH",
  maxLeverage: 10,
  markPrice: "3000.000000",
  markPriceUpdatedAtMs: NOW,
});
const MARKS = {
  [SOL.id]: { price: "150.000000", time: NOW },
  [ETH.id]: { price: "3000.000000", time: NOW },
};
const settingsOf = (id: string) => [SOL, ETH].find((market) => market.id === id);

const IDLE: MarketMarginState = {
  mode: "cross",
  holdsPosition: false,
  hasRestingOrder: false,
  hasExit: false,
  freeDirectSlots: 2,
};

const SOL_LONG: Position = {
  market: SOL.id,
  size: "10.000",
  entryPrice: "150.000000",
  quote: "-1500.000000",
  maintenanceMarginBps: 500,
};
const ETH_SHORT: Position = {
  market: ETH.id,
  size: "-2.000",
  entryPrice: "3000.000000",
  quote: "6000.000000",
  maintenanceMarginBps: 500,
};
const ETH_ISOLATED: IsolatedPositionState = {
  mode: "isolated",
  bucketMargin: "900",
  size: ETH_SHORT.size,
  quote: ETH_SHORT.quote!,
  maintenanceBps: 500,
};

const COLLATERAL: Balance = { asset: "nUSD", available: "400", reserved: "0", total: "500" };

const RESTING: OpenOrder = {
  orderId: "7",
  tag: "",
  market: SOL.id,
  side: "buy",
  type: "limit",
  price: "140.000000",
  size: "1.000",
  remainingSize: "1.000",
  reduceOnly: false,
  expiresAtMs: null,
};

const MARGIN: MarginAdapter = {
  ...MARGIN_NOT_AVAILABLE,
  marketMargin: () => IDLE,
  position: (market) => (market === ETH.id ? ETH_ISOLATED : null),
};

const NO_EXITS: PositionTriggerControls = {
  statusesFor: () => ({
    takeProfit: { state: "gone" },
    stopLoss: { state: "gone" },
    readAtMs: NOW,
  }),
  localFor: () => ({}),
  clearedFor: () => [],
  forgetCleared: () => {},
  apply: async () => ({ done: [], failure: null }),
  refresh: () => {},
  notice: null,
  announce: () => {},
  dismissNotice: () => {},
  blocked: null,
};

const under = (layout: ExchangeLayout, node: ReactNode) =>
  renderToStaticMarkup(<ExchangeLayoutProvider layout={layout}>{node}</ExchangeLayoutProvider>);

const count = (html: string, text: string) => html.split(text).length - 1;

const buttonsLabelled = (html: string, label: string) =>
  html.match(new RegExp(`<button[^>]*>${label}</button>`, "g")) ?? [];

function dock(layout: ExchangeLayout, tab: Tab): string {
  return under(
    layout,
    <AccountDock
      tab={tab}
      onTabChange={() => {}}
      positions={[SOL_LONG, ETH_SHORT]}
      openOrders={[RESTING]}
      ownFills={[]}
      balances={[]}
      collateral={COLLATERAL}
      marketSettings={settingsOf}
      marksByMarket={MARKS}
      now={NOW}
      hasWallet
      quoteSymbol="nUSD"
      onTransfer={async () => ({ kind: "ok" })}
      onClosePosition={() => {}}
      onReducePosition={() => {}}
      onCancelOrder={() => {}}
      cancellingOrderIds={new Set()}
      triggers={NO_EXITS}
      margin={MARGIN}
    />,
  );
}

function ticket(layout: ExchangeLayout): string {
  return under(
    layout,
    <OrderEntry
      market={SOL}
      mark={MARKS[SOL.id]}
      now={NOW}
      hasWallet
      walletReady
      walletLocked={false}
      balances={{}}
      collateral={{ asset: "nUSD", available: "0", reserved: "0", total: "0" }}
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
      margin={MARGIN}
    />,
  );
}

describe("while trading is paused for an upgrade", () => {
  it("reuses the first sentence of the upgrade notice as the one line a panel shows", () => {
    expect(MOVING_NOTICE.startsWith(MOVING_PAUSED)).toBe(true);
  });

  it("turns off the ticket's main button and its margin mode, with the reason said once", () => {
    const paused = ticket("moving");
    expect(count(paused, MOVING_PAUSED)).toBe(1);
    expect(paused).toMatch(/<button[^>]*disabled=""[^>]*>Place test long</);
    expect(paused).not.toContain("Get test funds");
    expect(paused).toMatch(/disabled=""[^>]*>Cross</);
    expect(paused).toMatch(/disabled=""[^>]*>Isolated</);
    const open = ticket("next");
    expect(open).not.toContain(MOVING_PAUSED);
    expect(open).toMatch(/<button(?![^>]*disabled="")[^>]*>Get test funds</);
    expect(open).not.toMatch(/disabled=""[^>]*>Cross</);
  });

  it("turns off a position's reduce, close, exits and margin, with one line for the list", () => {
    const paused = dock("moving", "positions");
    expect(count(paused, MOVING_PAUSED)).toBe(1);
    for (const label of ["Reduce", "Close position", "Add TP/SL", "Add or remove margin"]) {
      const buttons = buttonsLabelled(paused, label);
      expect(buttons.length, label).toBeGreaterThan(0);
      for (const button of buttons) expect(button, label).toContain('disabled=""');
    }
    const open = dock("next", "positions");
    expect(open).not.toContain(MOVING_PAUSED);
    for (const label of ["Reduce", "Close position", "Add TP/SL", "Add or remove margin"]) {
      for (const button of buttonsLabelled(open, label)) {
        expect(button, label).not.toContain('disabled=""');
      }
    }
  });

  it("keeps reading live: positions, figures and orders still show", () => {
    const paused = dock("moving", "positions");
    expect(paused).toContain("Break-even");
    expect(paused).toContain("10.000");
    expect(dock("moving", "openOrders")).toContain("140.00");
  });

  it("turns off each order's cancel, with one line for the list", () => {
    const paused = dock("moving", "openOrders");
    expect(count(paused, MOVING_PAUSED)).toBe(1);
    expect(buttonsLabelled(paused, "Cancel #7")[0]).toContain('disabled=""');
    const open = dock("next", "openOrders");
    expect(open).not.toContain(MOVING_PAUSED);
    expect(buttonsLabelled(open, "Cancel #7")[0]).not.toContain('disabled=""');
  });

  it("turns off the move between collateral and spot, with one line", () => {
    const paused = dock("moving", "balances");
    expect(count(paused, MOVING_PAUSED)).toBe(1);
    expect(buttonsLabelled(paused, "Transfer between collateral and spot")[0]).toContain(
      'disabled=""',
    );
    const open = dock("next", "balances");
    expect(open).not.toContain(MOVING_PAUSED);
    expect(buttonsLabelled(open, "Transfer between collateral and spot")[0]).not.toContain(
      'disabled=""',
    );
  });

  it("turns off a transfer already open, and the margin dialog's confirm says why", () => {
    const transfer = (layout: ExchangeLayout) =>
      under(
        layout,
        <TransferControl
          onTransfer={async () => ({ kind: "ok" })}
          collateral={{ ...COLLATERAL, transferable: "100" }}
          spot={null}
          quoteSymbol="nUSD"
          prefillAmount="10"
        />,
      );
    expect(buttonsLabelled(transfer("moving"), "Move")[0]).toContain('disabled=""');
    expect(buttonsLabelled(transfer("next"), "Move")[0]).not.toContain('disabled=""');

    const dialog = (layout: ExchangeLayout) =>
      under(
        layout,
        <MarginDialogBody
          target={{
            market: ETH.id,
            name: "ETH perpetual",
            position: ETH_ISOLATED,
            mark: "3000",
            tickSize: "0.01",
            priceDecimals: 2,
            quoteSymbol: "nUSD",
            available: "400",
            initialMarginBps: 1000,
            openBids: "0",
            openAsks: "0",
          }}
          adapter={MARGIN}
          onDone={() => {}}
          titleId="t"
        />,
      );
    expect(count(dialog("moving"), MOVING_PAUSED)).toBe(1);
    expect(dialog("next")).not.toContain(MOVING_PAUSED);
  });

  it("turns off the margin mode switch on its own", () => {
    const html = under(
      "moving",
      <MarginModeControl market={SOL.id} state={IDLE} adapter={MARGIN_NOT_AVAILABLE} />,
    );
    expect(html).toMatch(/disabled=""[^>]*>Cross</);
    expect(html).toMatch(/disabled=""[^>]*>Isolated</);
  });

  it("turns off the private orders panel's cancel, with the reason under it", () => {
    const rail = (layout: ExchangeLayout) =>
      under(
        layout,
        <WitnessRail
          market={SOL.id}
          order={{
            market: SOL.id,
            side: "buy",
            type: "limit",
            price: "140",
            size: "1",
            kind: "perp",
            baseUnit: "SOL",
            quoteUnit: "nUSD",
            priceDecimals: 2,
            sizeDecimals: 3,
          }}
          steps={[{ type: "resting", at: NOW }]}
          openOrder={RESTING}
          ownFills={[]}
          clientDurationMs={null}
          network="localnet"
          recentMarkets={[]}
          onSelectMarket={() => {}}
          hasAccountHistory={false}
          onViewFills={() => {}}
          onCancelAll={() => {}}
          onCancelOrder={() => {}}
          cancelling={false}
          now={NOW}
        />,
      );
    const paused = rail("moving");
    expect(count(paused, MOVING_PAUSED)).toBe(1);
    expect(buttonsLabelled(paused, "Cancel order 7")[0]).toContain('disabled=""');
    const open = rail("next");
    expect(open).not.toContain(MOVING_PAUSED);
    expect(buttonsLabelled(open, "Cancel order 7")[0]).not.toContain('disabled=""');
  });
});
