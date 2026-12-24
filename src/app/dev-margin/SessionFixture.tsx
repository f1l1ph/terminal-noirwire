"use client";

import { OrderEntry } from "@/components/OrderEntry";
import { panel, sectionLabel } from "@/components/ui/styles";
import type { MarketInfo } from "@/lib/market-data/types";
import type { MarketSessionState, SessionAdapter } from "@/lib/trading/sessionAdapter";
import { closedTagText } from "@/lib/trading/sessionOrders";
import type { Balance, MarketLimits, Position } from "@/lib/trading/types";

const NOW = new Date(2026, 11, 23, 10, 0).getTime();
const REOPENS = NOW + 20 * 3_600_000;

const MARKET: MarketInfo = {
  id: "NGME-PERP",
  kind: "perp",
  base: "GMEx",
  quote: "USDC",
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

const LIMITS: MarketLimits = {
  imBps: 2000,
  mmBps: 1000,
  takerFeeBps: 5,
  bandBps: 500,
  minSize: "0.000500",
  minNotional: "1.000000",
  positionCap: "1000.000000",
  maxOpenOrders: 10,
};

const FUNDED: Balance = { asset: "USDC", available: "1000", reserved: "0", total: "1000" };

const CLOSED: MarketSessionState = { state: "closed", reopensAt: REOPENS, closesAt: null };
const UNKNOWN: MarketSessionState = { state: "unknown", reopensAt: null, closesAt: null };

const LONG: Position = { market: MARKET.id, size: "2.000", entryPrice: "20.000000" };
const SHORT: Position = { market: MARKET.id, size: "-2.000", entryPrice: "24.000000" };

interface Scenario {
  label: string;
  state: MarketSessionState;
  position: Position | null;
  width: string;
}

const SCENARIOS: Scenario[] = [
  { label: "Closed, no position", state: CLOSED, position: null, width: "w-[360px]" },
  { label: "Closed, holding a long", state: CLOSED, position: LONG, width: "w-[360px]" },
  { label: "Closed, holding a short", state: CLOSED, position: SHORT, width: "w-[360px]" },
  { label: "Unknown", state: UNKNOWN, position: null, width: "w-[360px]" },
  { label: "Closed, holding a long, narrowest", state: CLOSED, position: LONG, width: "w-[280px]" },
];

const adapterOf = (state: MarketSessionState): SessionAdapter => ({ session: () => state });

/** A development-only page showing the order ticket and the closed tag for each session state, including the narrowest width, so they can be looked at without a live exchange. */
export function SessionFixture() {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-ink-strong text-[16px] font-medium">Trading session on the ticket</h2>
      <p className="text-warning text-[12px]">
        {`Markets list and header tag: ${closedTagText({ open: true }, CLOSED, NOW)}`}
      </p>
      <div className="flex flex-wrap items-start gap-3">
        {SCENARIOS.map((item) => (
          <div key={item.label} className={`${panel} ${item.width} flex flex-col gap-2 p-2`}>
            <p className={sectionLabel}>{item.label}</p>
            <OrderEntry
              market={MARKET}
              mark={{ price: "22.000000", time: NOW }}
              now={NOW}
              hasWallet
              walletReady
              walletLocked={false}
              balances={{}}
              collateral={FUNDED}
              accountError={null}
              accountLoaded
              onOrderUnknown={() => {}}
              unknownHold={null}
              onClearUnknownHold={() => {}}
              position={item.position}
              onCreateWallet={() => {}}
              onFund={async () => ({ kind: "noFaucet" })}
              grantAlreadyUsed={false}
              noFaucet={false}
              quoteSymbol="USDC"
              placeOrder={async () => {
                throw new Error("The fixture places no orders.");
              }}
              onOrderPlaced={() => {}}
              onTransferToSpot={null}
              supportsGoodFor
              placeOrderPending={false}
              ownerAddress="fixture"
              gate={null}
              makersListed={false}
              limits={LIMITS}
              compact
              session={adapterOf(item.state)}
            />
          </div>
        ))}
      </div>
    </section>
  );
}
