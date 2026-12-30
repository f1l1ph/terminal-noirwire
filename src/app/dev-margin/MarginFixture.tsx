"use client";

import { useState } from "react";
import { AccountDock, type Tab } from "@/components/AccountDock";
import { MarginModeControl } from "@/components/MarginModeControl";
import { BarStat } from "@/components/MarketContextBar";
import { panel, sectionLabel } from "@/components/ui/styles";
import { SessionFixture } from "./SessionFixture";
import type { MarketInfo } from "@/lib/market-data/types";
import { fundingBarText } from "@/lib/trading/fundingRate";
import type {
  AdapterResult,
  IsolatedPositionState,
  MarginAdapter,
  MarketFundingState,
  MarketMarginState,
} from "@/lib/trading/marginAdapter";
import type { MarketLimits, Position } from "@/lib/trading/types";

const NOW = 1_800_000_000_000;
const OK: AdapterResult = { ok: true };

const IDLE: MarketMarginState = {
  mode: "cross",
  holdsPosition: false,
  hasRestingOrder: false,
  hasExit: false,
  freeDirectSlots: 3,
};

const MODE_STATES: { label: string; state: MarketMarginState }[] = [
  { label: "Cross, free to change", state: IDLE },
  { label: "Isolated, free to change", state: { ...IDLE, mode: "isolated" } },
  { label: "Locked by a position", state: { ...IDLE, holdsPosition: true } },
  { label: "Locked by an order", state: { ...IDLE, hasRestingOrder: true } },
  { label: "Locked by an exit", state: { ...IDLE, hasExit: true } },
  {
    label: "Locked by all three",
    state: { ...IDLE, holdsPosition: true, hasRestingOrder: true, hasExit: true },
  },
  { label: "No free slot", state: { ...IDLE, freeDirectSlots: 0 } },
];

const FUNDING_STATES: { label: string; state: MarketFundingState }[] = [
  {
    label: "Longs pay",
    state: { ratePerHourPpm: 125, nextStepAtMs: NOW + 12 * 60_000, sessionOpen: true },
  },
  {
    label: "Shorts pay",
    state: { ratePerHourPpm: -80, nextStepAtMs: NOW + 65 * 60_000, sessionOpen: true },
  },
  {
    label: "Session closed",
    state: { ratePerHourPpm: 125, nextStepAtMs: NOW + 12 * 60_000, sessionOpen: false },
  },
];

const market = (id: string, base: string, tick: string, lot: string, mark: string): MarketInfo =>
  ({
    id,
    kind: "perp",
    base,
    quote: "USDC",
    tickSize: tick,
    lotSize: lot,
    maxLeverage: 5,
    markPrice: mark,
    markPriceUpdatedAtMs: NOW,
    change24hPercent: 0,
    volume24h: "0",
    openInterest: "0",
  }) as MarketInfo;

const MARKETS: MarketInfo[] = [
  market("NSOL-PERP", "SOL", "0.01", "0.001", "150.00"),
  market("NETH-PERP", "ETH", "0.10", "0.001", "3200.00"),
  market("NBTC-PERP", "BTC", "1.00", "0.0001", "64000.00"),
];

const POSITIONS: Position[] = [
  { market: "NSOL-PERP", size: "10.000", entryPrice: "148.00" },
  { market: "NETH-PERP", size: "-1.200", entryPrice: "3180.00" },
  { market: "NBTC-PERP", size: "0.0500", entryPrice: "63000.00" },
];

const LIMITS = new Map<string, MarketLimits>(
  MARKETS.map((item) => [
    item.id,
    {
      imBps: 1000,
      mmBps: 500,
      takerFeeBps: 5,
      bandBps: 400,
      minSize: item.lotSize,
      minNotional: "1",
      positionCap: "1000000",
      maxOpenOrders: 32,
    },
  ]),
);

const isolated = (size: string, quote: string, bucketMargin: string): IsolatedPositionState => ({
  mode: "isolated",
  size,
  quote,
  bucketMargin,
  maintenanceBps: 500,
});

const POSITION_STATES: Record<string, IsolatedPositionState> = {
  "NSOL-PERP": isolated("10.000", "-1480", "400"),
  "NETH-PERP": isolated("-1.200", "3816", "900"),
  "NBTC-PERP": { ...isolated("0.0500", "-3150", "0"), mode: "cross" },
};

const POSITION_FUNDING: Record<string, MarketFundingState> = {
  "NSOL-PERP": FUNDING_STATES[0]!.state,
  "NETH-PERP": FUNDING_STATES[0]!.state,
  "NBTC-PERP": FUNDING_STATES[2]!.state,
};

const POSITIONS_ADAPTER: MarginAdapter = {
  debts: () => [{ market: "NHYPE-PERP", owed: "52.000000" }],
  repayDebt: async () => OK,
  marketMargin: () => null,
  position: (id) => POSITION_STATES[id] ?? null,
  funding: (id) => POSITION_FUNDING[id] ?? null,
  setMarginMode: async () => OK,
  addMargin: async () => OK,
  removeMargin: async () => OK,
};

function modeAdapter(state: MarketMarginState): MarginAdapter {
  return { ...POSITIONS_ADAPTER, marketMargin: () => state };
}

/** A development-only page showing every state of the margin mode switch, the funding figures and the isolated position row, so they can be looked at without a live exchange. */
export function MarginFixture() {
  const [tab, setTab] = useState<Tab>("positions");
  return (
    <main className="mx-auto flex max-w-4xl flex-col gap-6 p-4">
      <section className="flex flex-col gap-3">
        <h1 className="text-ink-strong text-[16px] font-medium">Margin mode on the order ticket</h1>
        <div className="grid gap-3 sm:grid-cols-2">
          {MODE_STATES.map((item) => (
            <div key={item.label} className={`${panel} flex flex-col gap-2 p-3`}>
              <p className={sectionLabel}>{item.label}</p>
              <MarginModeControl
                market="NSOL-PERP"
                state={item.state}
                adapter={modeAdapter(item.state)}
              />
            </div>
          ))}
        </div>
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="text-ink-strong text-[16px] font-medium">Funding in the market header</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          {FUNDING_STATES.map((item) => {
            const shown = fundingBarText(item.state, NOW);
            return (
              <div key={item.label} className={`${panel} flex flex-col gap-2 p-3`}>
                <p className={sectionLabel}>{item.label}</p>
                <BarStat
                  label="Funding rate"
                  value={shown.value}
                  title={shown.title}
                  note={shown.note}
                />
              </div>
            );
          })}
        </div>
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="text-ink-strong text-[16px] font-medium">
          Positions: isolated paying, isolated receiving, cross with the session closed
        </h2>
        <div className="flex h-[640px] w-full max-w-[460px] flex-col">
          <AccountDock
            tab={tab}
            onTabChange={setTab}
            positions={POSITIONS}
            openOrders={[]}
            ownFills={[]}
            balances={[]}
            collateral={{ asset: "USDC", available: "1000", reserved: "0", total: "1000" }}
            marketSettings={(id) => MARKETS.find((item) => item.id === id)}
            marksByMarket={Object.fromEntries(
              MARKETS.map((item) => [item.id, { price: item.markPrice ?? "0", time: NOW }]),
            )}
            now={NOW}
            hasWallet
            quoteSymbol="USDC"
            onTransfer={null}
            onClosePosition={() => {}}
            onReducePosition={() => {}}
            onCancelOrder={null}
            cancellingOrderIds={new Set()}
            limits={LIMITS}
            margin={POSITIONS_ADAPTER}
          />
        </div>
      </section>
      <SessionFixture />
    </main>
  );
}
