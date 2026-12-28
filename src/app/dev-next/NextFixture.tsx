"use client";

import { useMemo, useState } from "react";
import { AccountDock, type Tab } from "@/components/AccountDock";
import type { PositionTriggerControls } from "@/components/hooks/usePositionTriggers";
import { useMediaQuery } from "@/components/hooks/useMediaQuery";
import { LayoutNotice } from "@/components/LayoutNotice";
import { MarketContextBar, PriceHeadline } from "@/components/MarketContextBar";
import { MarketMenu } from "@/components/MarketMenu";
import { OrderEntry } from "@/components/OrderEntry";
import { OrderNotice } from "@/components/OrderNotice";
import { PriceForSizePanel } from "@/components/PriceForSizePanel";
import { panel, sectionLabel } from "@/components/ui/styles";
import { partialFillStep, type OrderDescriptor, type RailStep } from "@/components/WitnessRail";
import { ExchangeLayoutProvider } from "@/components/UpgradePause";
import { LAYOUT_CHANGED_REASON, MOVING_REASON, type ExchangeLayout } from "@/lib/rollup/layout";
import { walkLimitReason } from "@/lib/rollup/outcome";
import { toFixedPoint } from "@/lib/trading/decimal";
import {
  describeNextLayoutError,
  NEXT_PROGRAM_ERROR,
  profitWaitingText,
} from "@/lib/rollup/nextRefusals";
import { exitListNotice, exitRowReports, splitExitRows } from "@/lib/trading/exitList";
import { EXIT_COVERS_NO_LOT, exitCapabilityFor } from "@/lib/trading/orderExits";
import { marginLookup, otherCrossPositionsBeside } from "@/lib/trading/positionRisk";
import { earlierExitKept } from "@/lib/trading/rollupClient";
import { listedLocal, listedStatuses } from "@/lib/trading/listedExits";
import {
  exitsAfterUpgrade,
  type LocalTrigger,
  type LocalTriggers,
} from "@/lib/trading/triggerStore";
import type {
  ListedExit,
  ListedExits,
  PlaceOrderResult,
  TriggerKind,
  TriggerStatuses,
} from "@/lib/trading/types";
import {
  FILL_LIMIT_TICKET,
  LIMITS,
  MARKETS,
  MARKS,
  marginAdapterOf,
  marketById,
  NOW,
  scenarioData,
  sessionOf,
  type NextScenario,
} from "./nextFixtureData";

const EXIT_LIMIT = 8;
const DESKTOP_QUERY = "(min-width: 900px)";

const remembered = (price: string, long: boolean, layout?: ExchangeLayout): LocalTrigger => ({
  price,
  size: null,
  slippageBps: 100,
  long,
  setAtMs: NOW - 20 * 60_000,
  ...(layout ? { layout } : {}),
});

/** Set before the move: while the exchange moves, every one is cleared. */
const LOCAL: Record<string, LocalTriggers> = {
  "NSOL-PERP": {
    takeProfit: remembered("196.00", true),
    stopLoss: remembered("172.00", true),
  },
  "NNVDA-PERP": { stopLoss: remembered("168.00", true) },
};

/** Set before the upgrade, except the SOL stop loss, set again on the next layout since. */
const LOCAL_ACROSS_UPGRADE: Record<string, LocalTriggers> = {
  "NSOL-PERP": {
    takeProfit: remembered("196.00", true),
    stopLoss: remembered("172.00", true, "next"),
  },
  "NNVDA-PERP": { stopLoss: remembered("168.00", true) },
};

const layoutOf = (scenario: NextScenario): ExchangeLayout =>
  scenario === "moving" ? "moving" : "next";

const ARMED: TriggerStatuses = {
  takeProfit: { state: "armed" },
  stopLoss: { state: "armed" },
  readAtMs: NOW - 4_000,
};

const listedExit = (
  id: string,
  kind: TriggerKind,
  price: string,
  over: Partial<ListedExit> = {},
): ListedExit => ({
  id,
  kind,
  price,
  size: null,
  slippageBps: 100,
  withOrder: false,
  state: "armed",
  ...over,
});

const listed = (exits: ListedExit[]): ListedExits => ({ exits, readAtMs: NOW - 4_000 });

/** The exits the exchange lists for each position, read from it on any device. */
const LISTED: Record<string, ListedExits> = {
  "NSOL-PERP": listed([
    listedExit("31", "takeProfit", "196.00"),
    listedExit("21", "stopLoss", "172.00"),
  ]),
  "NNVDA-PERP": listed([listedExit("41", "stopLoss", "168.00")]),
};

/** What the order with eight exits left on the position: the six the exchange set. */
const LISTED_AFTER_ORDER: Record<string, ListedExits> = {
  "NSOL-PERP": listed([
    ...["186.00", "190.00", "194.00", "198.00", "202.00"].map((price, index) =>
      listedExit(`1${index}`, "takeProfit", price, { size: "0.500", withOrder: true }),
    ),
    listedExit("16", "stopLoss", "174.00", { withOrder: true }),
  ]),
};

const LISTED_ACROSS_UPGRADE: Record<string, ListedExits> = {
  "NSOL-PERP": listed([listedExit("21", "stopLoss", "172.00")]),
};

const EIGHT_EXITS = [
  { id: "tp1", kind: "takeProfit", price: "186.00" },
  { id: "tp2", kind: "takeProfit", price: "190.00" },
  { id: "tp3", kind: "takeProfit", price: "194.00" },
  { id: "tp4", kind: "takeProfit", price: "198.00" },
  { id: "tp5", kind: "takeProfit", price: "202.00" },
  { id: "tp6", kind: "takeProfit", price: "206.00" },
  { id: "sl1", kind: "stopLoss", price: "174.00" },
  { id: "sl2", kind: "stopLoss", price: "170.00" },
] as const;

const EIGHT_EXITS_NOTICE = exitListNotice(
  exitRowReports({
    split: splitExitRows(EIGHT_EXITS, 2),
    order: "filled",
    refusals: {
      tp6: describeNextLayoutError(NEXT_PROGRAM_ERROR.heapBestEffortFull) ?? "It was not accepted.",
      sl2: EXIT_COVERS_NO_LOT,
    },
  }),
);

function noticeOf(scenario: NextScenario): PositionTriggerControls["notice"] {
  if (scenario === "exits") {
    return {
      market: "NSOL-PERP",
      lines: ["Your order filled: 3.000 SOL.", ...EIGHT_EXITS_NOTICE.lines],
      failure: null,
    };
  }
  if (scenario === "edit") {
    return {
      market: "NSOL-PERP",
      lines: ["Take profit set at 196.00."],
      failure: earlierExitKept("takeProfit"),
    };
  }
  return null;
}

/** While the exchange moves no exit stands; on the next layout each one is read from the exchange's list. */
function triggerControlsOf(scenario: NextScenario): PositionTriggerControls {
  const common = {
    forgetCleared: () => {},
    apply: async () => ({ done: [], failure: null }),
    refresh: () => {},
    notice: noticeOf(scenario),
    announce: () => {},
    dismissNotice: () => {},
    blocked: null,
  };
  if (scenario === "moving") {
    const moving = (id: string) => exitsAfterUpgrade(LOCAL[id] ?? {}, ARMED, "moving");
    return {
      ...common,
      statusesFor: (id) => moving(id).statuses,
      localFor: (id) => moving(id).local,
      clearedFor: (id) => moving(id).cleared,
    };
  }
  const read =
    scenario === "exits"
      ? LISTED_AFTER_ORDER
      : scenario === "upgraded"
        ? LISTED_ACROSS_UPGRADE
        : LISTED;
  const before = scenario === "upgraded" ? LOCAL_ACROSS_UPGRADE : {};
  const listedFor = (id: string) => read[id] ?? listed([]);
  return {
    ...common,
    statusesFor: (id) => listedStatuses(listedFor(id)),
    localFor: (id) => listedLocal(listedFor(id), {}, true),
    listedFor,
    clearedFor: (id) => exitsAfterUpgrade(before[id] ?? {}, null, "next").cleared,
  };
}

const REFUSED_ORDER: OrderDescriptor = {
  market: "NSOL-PERP",
  side: "buy",
  type: "market",
  price: "183.10",
  size: "2.000",
  kind: "perp",
  baseUnit: "SOL",
  quoteUnit: "USDC",
  priceDecimals: 2,
  sizeDecimals: 3,
};

const REFUSAL_CODES = [
  NEXT_PROGRAM_ERROR.sessionClosed,
  NEXT_PROGRAM_ERROR.marginModeLocked,
  NEXT_PROGRAM_ERROR.isolatedNeedsInlineSlot,
  NEXT_PROGRAM_ERROR.isolatedBucketShort,
  NEXT_PROGRAM_ERROR.isolatedDebtOutstanding,
  NEXT_PROGRAM_ERROR.exitLimit,
  NEXT_PROGRAM_ERROR.exitOnClosingOrder,
  NEXT_PROGRAM_ERROR.heapBestEffortFull,
  NEXT_PROGRAM_ERROR.pauseNotSettled,
];

/** Every plain-language refusal a trader can meet on the next layout, each in the ticket's own last-order line. */
function RefusalWording() {
  const lines = [
    ...REFUSAL_CODES.map((code) => describeNextLayoutError(code) ?? ""),
    MOVING_REASON,
    LAYOUT_CHANGED_REASON,
    profitWaitingText(NOW + 26 * 60 * 60_000, NOW),
  ];
  return (
    <section className={`${panel} flex flex-col gap-3 p-3`} aria-label="Refusal wording">
      <h2 className={sectionLabel}>Refusals as the ticket shows them</h2>
      <ul className="grid gap-3 min-[700px]:grid-cols-2 min-[1400px]:grid-cols-3">
        {lines.map((line) => (
          <li key={line}>
            <OrderNotice
              order={REFUSED_ORDER}
              steps={[{ type: "rejected", at: NOW - 30_000, detail: line }]}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

const FILL_LIMIT_ORDER: OrderDescriptor = { ...REFUSED_ORDER, size: "10.500" };

/** The order the fill limit scenario sends, as the ticket's last-order line and the rail show it once it ended. */
function fillLimitSteps(placed: PlaceOrderResult | undefined): RailStep[] {
  const ended = placed ? partialFillStep(placed) : null;
  return ended ? [{ ...ended, at: NOW - 30_000 }] : [];
}

/** Every way an order can end early with the rest cancelled, each as the rail and the ticket's last-order line show it. */
function EndedEarlyWording({ placed }: { placed: PlaceOrderResult | undefined }) {
  const notices: { key: string; steps: RailStep[] }[] = [
    { key: "fillLimit", steps: fillLimitSteps(placed) },
    {
      key: "walkPart",
      steps: [{ type: "partiallyFilled", at: NOW - 30_000, detail: walkLimitReason(true) }],
    },
    {
      key: "walkNone",
      steps: [{ type: "cancelled", at: NOW - 30_000, detail: walkLimitReason(false) }],
    },
  ];
  return (
    <section className={`${panel} flex flex-col gap-3 p-3`} aria-label="Orders that ended early">
      <h2 className={sectionLabel}>Orders that ended early, as the rail shows them</h2>
      <ul className="grid gap-3 min-[700px]:grid-cols-2 min-[1400px]:grid-cols-3">
        {notices.map(({ key, steps }) => (
          <li key={key}>
            <OrderNotice order={FILL_LIMIT_ORDER} steps={steps} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * A development-only stand-in for the trading screen on the exchange's next
 * account layout: eleven markets with weekend sessions, funding, margin modes,
 * the list of exits and the layout notice, each scenario a state that is hard
 * to reach on a running exchange.
 */
export function NextFixture({ scenario }: { scenario: NextScenario }) {
  const data = scenarioData(scenario);
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const [selected, setSelected] = useState(data.selected);
  const [tab, setTab] = useState<Tab>("positions");
  const margin = useMemo(() => marginAdapterOf(data), [data]);
  const marginOf = useMemo(() => marginLookup(margin, marketById), [margin]);
  const controls = useMemo(() => triggerControlsOf(scenario), [scenario]);
  const market = marketById(selected);
  const mark = MARKS[selected] ?? null;
  const position = data.positions.find((held) => held.market === selected) ?? null;
  const empty = data.positions.length === 0 && data.collateral.total === "0";
  const paused = scenario === "moving";
  const session = sessionOf(scenario);

  const ticket = (
    <OrderEntry
      key={selected}
      market={market}
      mark={mark}
      now={NOW}
      hasWallet
      walletReady
      walletLocked={false}
      balances={{}}
      collateral={data.collateral}
      accountError={null}
      accountLoaded
      onOrderUnknown={() => {}}
      unknownHold={null}
      onClearUnknownHold={() => {}}
      position={position}
      openOrders={[]}
      onCreateWallet={() => {}}
      onFund={async () => ({ kind: "noFaucet" })}
      grantAlreadyUsed={false}
      noFaucet
      quoteSymbol="USDC"
      placeOrder={async () => {
        if (!data.placed) throw new Error("The fixture places no orders.");
        return { result: data.placed, clientDurationMs: 0 };
      }}
      onOrderPlaced={() => {}}
      onTransferToSpot={null}
      supportsGoodFor
      placeOrderPending={false}
      ownerAddress="fixture"
      gate={null}
      makersListed={false}
      limits={LIMITS.get(selected)}
      compact={!desktop}
      otherCrossPositions={otherCrossPositionsBeside(selected, data.positions, marginOf)}
      priceCurve={selected === data.selected ? (data.priceCurve ?? null) : null}
      onRequestDeposit={empty ? () => {} : null}
      applyExits={async () => ({ done: [], failure: null })}
      announceExits={() => {}}
      exitCapability={exitCapabilityFor(EXIT_LIMIT)}
      margin={margin}
      session={session}
      lastOrderStatus={
        scenario === "refusals" ? (
          <OrderNotice
            order={REFUSED_ORDER}
            steps={[
              {
                type: "rejected",
                at: NOW - 30_000,
                detail: describeNextLayoutError(NEXT_PROGRAM_ERROR.marginModeLocked) ?? "",
              },
            ]}
            compact
          />
        ) : scenario === "fillLimit" ? (
          <OrderNotice order={FILL_LIMIT_ORDER} steps={fillLimitSteps(data.placed)} compact />
        ) : undefined
      }
    />
  );

  const dock = (
    <AccountDock
      tab={tab}
      onTabChange={setTab}
      positions={data.positions}
      openOrders={data.openOrders ?? []}
      ownFills={[]}
      balances={[]}
      collateral={data.collateral}
      marketSettings={marketById}
      marksByMarket={MARKS}
      now={NOW}
      hasWallet
      quoteSymbol="USDC"
      onTransfer={paused ? async () => ({ kind: "ok" }) : null}
      onClosePosition={() => {}}
      onReducePosition={() => {}}
      onCancelOrder={paused ? () => {} : null}
      cancellingOrderIds={new Set()}
      limits={LIMITS}
      triggers={controls}
      margin={margin}
      session={session}
    />
  );

  const page = (
    <div className="bg-base flex min-h-dvh flex-col">
      {paused && <LayoutNotice layout="moving" />}
      <main className="flex flex-1 flex-col gap-2 px-3 pt-2 pb-2 sm:px-4">
        {desktop ? (
          <MarketContextBar
            market={market}
            mark={mark}
            now={NOW}
            quoteSymbol="USDC"
            markets={MARKETS}
            onSelectMarket={setSelected}
            margin={margin}
            session={session}
          />
        ) : (
          <div className="bg-surface border-line-subtle rounded-panel flex items-center justify-between gap-3 px-3 py-2">
            <MarketMenu
              market={market}
              markets={MARKETS}
              selectedMark={mark}
              onSelect={setSelected}
              now={NOW}
              session={session}
              placement="sheet"
            />
            <div className="min-w-0 [&>div]:items-end [&>div>span:last-child]:justify-end">
              <PriceHeadline market={market} mark={mark} now={NOW} size="compact" />
            </div>
          </div>
        )}
        {scenario === "refusals" && <RefusalWording />}
        {scenario === "fillLimit" && (
          <div className="grid items-start gap-2 min-[900px]:grid-cols-[1fr_320px]">
            <EndedEarlyWording placed={data.placed} />
            <PriceForSizePanel
              market={market}
              curve={data.priceCurve ?? null}
              markPrice={toFixedPoint(mark?.price ?? "0")}
              ticketSize={FILL_LIMIT_TICKET}
              quoteSymbol="USDC"
              now={NOW}
              bordered
            />
          </div>
        )}
        {desktop ? (
          <div className="flex flex-1 items-start gap-2">
            <div className="flex min-h-[640px] min-w-0 flex-1 flex-col">{dock}</div>
            <div
              className={`${panel} w-[380px] shrink-0 overflow-hidden min-[1800px]:w-[420px]`}
              data-panel="ticket"
            >
              {ticket}
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {ticket}
            <div className="flex min-h-[260px] flex-col">{dock}</div>
          </div>
        )}
      </main>
    </div>
  );

  return <ExchangeLayoutProvider layout={layoutOf(scenario)}>{page}</ExchangeLayoutProvider>;
}
