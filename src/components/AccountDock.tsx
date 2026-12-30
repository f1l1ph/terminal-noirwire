"use client";

import { useState } from "react";
import { useTripwireMood } from "@/components/TripwireContext";
import { positionCardRule } from "@/lib/trading/tripwire";
import { fromFixedPoint } from "@/lib/trading/decimal";
import { positionEntryEstimate } from "@/lib/trading/entryEstimate";
import {
  accountLeverage,
  accountRoom,
  crossPositions,
  formatLeverage,
  leverageRatio,
  marginLookup,
  marketRoomCosts,
  positionRisks,
  positionSafeCut,
  unknownPositionRisks,
  type PositionRisk,
  type SafeCut,
} from "@/lib/trading/positionRisk";
import type { LiquidationRoom } from "@/lib/trading/liquidationRoom";
import { FUNDING_NOTE, UNPRICED_NOTE } from "@/lib/trading/liquidationCopy";
import {
  IsolatedLiquidationHelp,
  PositionLiquidationHelp,
  RoomLine,
} from "@/components/LiquidationHelp";
import { HoldingThroughClose } from "@/components/HoldingThroughClose";
import { EarningsAhead } from "@/components/EarningsAhead";
import { EARNINGS, earningsFor } from "@/lib/market-data/earnings";
import { sessionAt } from "@/lib/market-data/session";
import { SESSION_NOT_AVAILABLE, type SessionAdapter } from "@/lib/trading/sessionAdapter";
import { windDownText } from "@/lib/trading/sessionOrders";
import { holdThroughClose } from "@/lib/trading/closeHold";
import { earningsAhead } from "@/lib/trading/earningsAhead";
import {
  formatClockTime,
  formatDecimal,
  formatMoney,
  formatTimeLeft,
  UNAVAILABLE,
} from "@/lib/format";
import { isStale, STALE_MARK_MS } from "@/lib/market-data/selectors";
import { TRIGGER_NAME } from "@/lib/trading/triggers";
import { marketDisplayName } from "@/lib/market-data/displayName";
import { shownPriceDecimals, sizeDecimalsOf } from "@/lib/market-data/precision";
import { ASSUMED_TAKER_FEE_BPS, MAINTENANCE_MARGIN_BPS } from "@/lib/trading/risk";
import { marketExposure } from "@/lib/trading/sizing";
import type { OwnFillRecord } from "@/lib/trading/tags";
import type {
  Balance,
  MarketLimits,
  MarketSettingsLookup,
  OpenOrder,
  Position,
} from "@/lib/trading/types";
import { availableLabel, isAvailableUnknown } from "@/lib/trading/balanceDisplay";
import { btnGhost, sectionLabel } from "@/components/ui/styles";
import type { PositionTriggerControls } from "@/components/hooks/usePositionTriggers";
import { TriggerEditor, TriggerNotice, TriggerRow } from "@/components/PositionTriggers";
import { TransferControl, type TransferFn } from "@/components/TransferControl";
import { UpgradePausedLine, useNextLayout, useUpgradePaused } from "@/components/UpgradePause";
import { isMainnetBuild } from "@/lib/network";
import { walletlessDockText } from "@/lib/trading/uiRules";
import { ACCOUNT_NOT_SHOWN_AWAY } from "@/lib/trading/openCopy";
import { fundingLineFor } from "@/lib/trading/fundingRate";
import { MARGIN_NOT_AVAILABLE, type MarginAdapter } from "@/lib/trading/marginAdapter";
import {
  BucketDebts,
  IsolatedMarginLine,
  isolatedRisk,
  liquidationWords,
  positionLiquidation,
} from "@/components/IsolatedMargin";

const NO_LIMITS: ReadonlyMap<string, MarketLimits> = new Map();

const percentOfBps = (bps: number): string => `${bps / 100}%`;

export type Tab = "positions" | "openOrders" | "fills" | "balances" | "margin";

const TABS: { id: Tab; label: string }[] = [
  { id: "positions", label: "Positions" },
  { id: "openOrders", label: "Open orders" },
  { id: "fills", label: "Fills" },
  { id: "balances", label: "Balances" },
  { id: "margin", label: "Margin" },
];

export function AccountDock({
  tab,
  onTabChange,
  positions,
  openOrders,
  expiryNow,
  ownFills,
  balances,
  collateral,
  marketSettings,
  marksByMarket,
  now,
  hasWallet,
  quoteSymbol,
  onTransfer,
  onClosePosition,
  onReducePosition,
  onCancelOrder,
  cancellingOrderIds,
  limits = NO_LIMITS,
  exposureUnreadable = false,
  unseated = false,
  transfers = null,
  bordered = true,
  triggers = null,
  figuresAway = false,
  margin = MARGIN_NOT_AVAILABLE,
  session = SESSION_NOT_AVAILABLE,
}: {
  /** Where each position's margin mode, margin and funding come from; nothing about them is shown while it has none. */
  margin?: MarginAdapter;
  /** Each market's session as the exchange states it; a position in a market being closed for good is settled, not closed by an order. */
  session?: SessionAdapter;
  /** Trading is on another device, so the lists are not loaded here: each tab says so instead of showing an empty state that would claim there is nothing. */
  figuresAway?: boolean;
  tab: Tab;
  onTabChange: (tab: Tab) => void;
  positions: Position[];
  openOrders: OpenOrder[];
  /** The time an order's expiry is compared with: the rollup's clock, which can differ from this device's. Defaults to `now`. */
  expiryNow?: number;
  ownFills: OwnFillRecord[];
  balances: Balance[];
  /** The separate perpetuals collateral account. `null` in dev mode: one balance, not two. */
  collateral: Balance | null;
  marketSettings: MarketSettingsLookup;
  marksByMarket: Record<string, { price: string; time: number } | null>;
  now: number;
  hasWallet: boolean;
  /** The quote token's name as the venue gives it (nUSD, USDC); empty while not yet known. */
  quoteSymbol: string;
  /** Null in dev mode and wherever there is no spot market to move funds to. */
  onTransfer: TransferFn | null;
  /** A reduce-only market order for the position's full size, one click after the usual confirmation. */
  onClosePosition: (position: Position) => void;
  /** Prefills the order form with this position's closing direction and `size` (the whole position unless given), reduce-only, without submitting. */
  onReducePosition: (position: Position, size?: string) => void;
  onCancelOrder: ((market: string, orderId: string) => void) | null;
  /** Ids of the orders whose cancel is running; each row's cancel is off by its own id. */
  cancellingOrderIds: ReadonlySet<string>;
  /** Each market's ratios as its account states them, by symbol; the estimates assume defaults for a market not listed. */
  limits?: ReadonlyMap<string, MarketLimits>;
  /** The account holds exposure in a market this terminal cannot read: margin and liquidation figures are unknown. */
  exposureUnreadable?: boolean;
  /** The account holds no seat, so there is nothing to list: the tabs give way to the prompt to deposit. */
  unseated?: boolean;
  /** Deposits, withdrawals and the transfers that did not finish, shown above the tabs. */
  transfers?: React.ReactNode;
  /** False inside the desktop Account panel frame, which already supplies the border. True (default) on phone, where this renders standalone. */
  bordered?: boolean;
  /** Take profit and stop loss on each position; null wherever the exchange does not offer them, which shows nothing new. */
  triggers?: PositionTriggerControls | null;
}) {
  const showsFigures = hasWallet && !figuresAway && !unseated;
  return (
    <div
      className={`flex min-h-0 flex-1 flex-col ${bordered ? "bg-surface border-line-subtle rounded-panel border" : ""}`}
    >
      <div
        className="border-line-subtle flex shrink-0 gap-1 overflow-x-auto border-b p-2"
        role="tablist"
        aria-label="Account"
      >
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            onClick={() => onTabChange(item.id)}
            className={`rounded-tile focus-visible:outline-ink-strong min-h-11 px-3 text-[13px] whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-[-2px] max-sm:flex-1 max-sm:px-1 max-sm:text-[12px] ${
              tab === item.id ? "bg-elevated text-ink-strong" : "text-dim hover:bg-surface-raised"
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3" role="tabpanel">
        {hasWallet && transfers && <div className="-mx-3 -mt-3 mb-3">{transfers}</div>}
        {!hasWallet && (
          <div className="flex h-full min-h-[96px] flex-col items-center justify-center gap-1 text-center">
            <p className="text-dim text-[13px]">{walletlessDockText(isMainnetBuild())}</p>
          </div>
        )}
        {hasWallet && figuresAway && (
          <div className="flex h-full min-h-[96px] flex-col items-center justify-center gap-1 text-center">
            <p className="text-dim text-[13px]">{ACCOUNT_NOT_SHOWN_AWAY}</p>
          </div>
        )}
        {hasWallet && !figuresAway && unseated && (
          <EmptyState
            title="Deposit to start trading"
            hint="Your trading account holds nothing yet. Your first deposit opens it."
          />
        )}
        {showsFigures && tab === "positions" && (
          <BucketDebts adapter={margin} quoteSymbol={quoteSymbol} />
        )}
        {showsFigures && tab === "positions" && (
          <PositionsTable
            positions={positions}
            openOrders={openOrders}
            collateral={collateral}
            marketSettings={marketSettings}
            marksByMarket={marksByMarket}
            now={now}
            quoteSymbol={quoteSymbol}
            limits={limits}
            exposureUnreadable={exposureUnreadable}
            onClose={onClosePosition}
            onReduce={onReducePosition}
            triggers={triggers}
            margin={margin}
            session={session}
          />
        )}
        {showsFigures && tab === "openOrders" && (
          <OpenOrdersTable
            openOrders={openOrders}
            marketSettings={marketSettings}
            now={expiryNow ?? now}
            onCancel={onCancelOrder}
            cancellingOrderIds={cancellingOrderIds}
          />
        )}
        {showsFigures && tab === "fills" && (
          <FillsTable fills={ownFills} marketSettings={marketSettings} />
        )}
        {showsFigures && tab === "balances" && (
          <BalancesTable
            balances={balances}
            collateral={collateral}
            quoteSymbol={quoteSymbol}
            onTransfer={onTransfer}
            now={now}
          />
        )}
        {showsFigures && tab === "margin" && (
          <MarginTable
            positions={positions}
            collateral={collateral}
            marksByMarket={marksByMarket}
            now={now}
            marketSettings={marketSettings}
            quoteSymbol={quoteSymbol}
            limits={limits}
            exposureUnreadable={exposureUnreadable}
            margin={margin}
          />
        )}
      </div>
    </div>
  );
}

function freshMarkLookup(
  marksByMarket: Record<string, { price: string; time: number } | null>,
  now: number,
): (market: string) => string | null {
  return (market) => {
    const mark = marksByMarket[market];
    return mark && !isStale(mark.time, now, STALE_MARK_MS) ? mark.price : null;
  };
}

/**
 * The cross account's room before liquidation where the dock shows the
 * program's own figures (null elsewhere), unknown while the account holds
 * exposure this terminal cannot read. Collateral covers only the cross
 * positions, so with none of them there is no account line.
 */
function roomOf(
  risks: Map<string, PositionRisk> | null,
  exposureUnreadable: boolean,
  crossPositions: Position[],
  collateral: Balance | null,
  markOf: (market: string) => string | null,
  limits: ReadonlyMap<string, MarketLimits>,
  marketSettings: MarketSettingsLookup,
): LiquidationRoom | null {
  if (risks === null) return null;
  if (exposureUnreadable) return { kind: "unknown" };
  if (crossPositions.length === 0) return null;
  return accountRoom(
    crossPositions,
    collateral?.total ?? null,
    markOf,
    marketRoomCosts(limits, marketSettings),
  );
}

const ISOLATED_LIQUIDATION_BASIS =
  "Estimate from this position's own margin and this market's maintenance margin, computed on this device. Not confirmed by the exchange.";

function liquidationCell(
  risk: PositionRisk | undefined,
  priceDecimals: number,
): { value: string; title: string } {
  const basis = risk?.isolated
    ? ISOLATED_LIQUIDATION_BASIS
    : `Estimate from your collateral, every position that is not isolated and this market's own maintenance margin, computed on this device. ${FUNDING_NOTE}`;
  const estimate = risk?.liquidation;
  if (!estimate || estimate.kind === "unknown") {
    return {
      value: UNAVAILABLE,
      title: `Not available: a price or margin setting is missing. ${basis}`,
    };
  }
  if (estimate.kind === "none") {
    return { value: "None", title: `No price move against this position liquidates it. ${basis}` };
  }
  if (estimate.kind === "now") {
    return {
      value: "At risk now",
      title: `${risk?.isolated ? "This position" : "Your account"} is below its maintenance margin at the current price. ${basis}`,
    };
  }
  return {
    value: formatDecimal(fromFixedPoint(estimate.price, priceDecimals), priceDecimals),
    title: basis,
  };
}

const LEVERAGE_BASIS = `Value at the current mark divided by your account equity: your collateral plus the P&L at the mark of every position that is not isolated. An isolated position is backed by its own margin alone, so it is left out. It moves with the price. ${FUNDING_NOTE}`;
const LEVERAGE_UNAVAILABLE = `Not available: it needs a fresh mark for every position that is not isolated, and positive account equity. ${LEVERAGE_BASIS}`;
const ISOLATED_LEVERAGE_BASIS = `Position value at the current mark divided by this position's own margin plus its P&L. It moves with the price. ${FUNDING_NOTE}`;
const ISOLATED_LEVERAGE_UNAVAILABLE = `Not available: it needs a fresh mark and margin left on this position. ${ISOLATED_LEVERAGE_BASIS}`;

function leverageCell(
  ratio: number | null,
  maxLeverage: number | null,
  isolated: boolean,
): { value: string; title: string } {
  if (ratio === null) {
    return {
      value: UNAVAILABLE,
      title: isolated ? ISOLATED_LEVERAGE_UNAVAILABLE : LEVERAGE_UNAVAILABLE,
    };
  }
  const value = formatLeverage(ratio);
  return {
    value: maxLeverage !== null ? `${value} of ${maxLeverage}x max` : value,
    title: isolated ? ISOLATED_LEVERAGE_BASIS : LEVERAGE_BASIS,
  };
}

function PositionsTable({
  positions,
  openOrders,
  collateral,
  marketSettings,
  marksByMarket,
  now,
  quoteSymbol,
  limits,
  exposureUnreadable,
  onClose,
  onReduce,
  triggers,
  margin,
  session,
}: {
  margin: MarginAdapter;
  session: SessionAdapter;
  positions: Position[];
  /** Resting orders count toward what an isolated position's margin must keep. */
  openOrders: OpenOrder[];
  collateral: Balance | null;
  marketSettings: MarketSettingsLookup;
  marksByMarket: Record<string, { price: string; time: number } | null>;
  now: number;
  quoteSymbol: string;
  limits: ReadonlyMap<string, MarketLimits>;
  exposureUnreadable: boolean;
  onClose: (position: Position) => void;
  onReduce: (position: Position, size?: string) => void;
  triggers: PositionTriggerControls | null;
}) {
  const [editingMarket, setEditingMarket] = useState<string | null>(null);
  const tripwireMood = useTripwireMood();
  const upgradePaused = useUpgradePaused();
  const open = positions.filter((position) => Number(position.size) !== 0);
  const editing = triggers ? open.find((position) => position.market === editingMarket) : undefined;
  const editingSettings = editing ? marketSettings(editing.market) : undefined;
  const editingMark = editing ? (marksByMarket[editing.market] ?? null) : null;
  if (open.length === 0) {
    return (
      <>
        {triggers && <TriggerNotice controls={triggers} />}
        {exposureUnreadable ? (
          <UnreadableExposureNote />
        ) : (
          <EmptyState
            title="No positions yet"
            hint="Your positions appear here once an order fills."
          />
        )}
      </>
    );
  }
  const markOf = freshMarkLookup(marksByMarket, now);
  const marginOf = marginLookup(margin, marketSettings);
  const risks = exposureUnreadable
    ? unknownPositionRisks(open)
    : positionRisks(open, collateral?.total ?? null, markOf, marginOf);
  const crossOpen = crossPositions(open, marginOf);
  const room = roomOf(
    risks,
    exposureUnreadable,
    crossOpen,
    collateral,
    markOf,
    limits,
    marketSettings,
  );
  return (
    <>
      <UpgradePausedLine className="mb-2" />
      {exposureUnreadable && <UnreadableExposureNote />}
      {room && (
        <div className="mb-2">
          <RoomLine
            room={room}
            quoteSymbol={quoteSymbol}
            withNote={false}
            isolatedLeftOut={crossOpen.length < open.length}
          />
        </div>
      )}
      {triggers && <TriggerNotice controls={triggers} />}
      {triggers && editing && editingSettings && (
        <TriggerEditor
          key={editing.market}
          position={editing}
          settings={editingSettings}
          mark={
            editingMark && !isStale(editingMark.time, now, STALE_MARK_MS) ? editingMark.price : null
          }
          limits={limits.get(editing.market)}
          quoteSymbol={quoteSymbol}
          controls={triggers}
          onClose={() => setEditingMarket(null)}
        />
      )}
      <ul className="flex flex-col gap-2">
        {open.map((position) => {
          const settings = marketSettings(position.market);
          const size = Number(position.size);
          const long = size > 0;
          const priceDecimals = settings ? shownPriceDecimals(settings) : 2;
          const sizeDecimals = position.sizeDecimals ?? (settings ? sizeDecimalsOf(settings) : 4);
          const mark = marksByMarket[position.market] ?? null;
          const markUsable = mark && !isStale(mark.time, now, STALE_MARK_MS);
          const risk = risks?.get(position.market);
          const closure = settings ? holdThroughClose({ market: settings, now }) : null;
          const ahead = settings
            ? earningsAhead({
                market: settings,
                earnings: earningsFor(EARNINGS, position.market),
                move: risk?.move ?? { kind: "unknown" },
                now,
              })
            : null;
          const settlesAt = session.session(position.market)?.windDownPrice;
          const safeCutFor = (percent: number): SafeCut =>
            exposureUnreadable || settlesAt !== undefined
              ? { kind: "unknown" }
              : positionSafeCut(
                  open,
                  collateral?.total ?? null,
                  markOf,
                  position.market,
                  percent,
                  limits.get(position.market),
                  settings,
                  marginOf,
                );
          const unrealised = risks
            ? risk?.pnlAtoms == null
              ? null
              : Number(fromFixedPoint(risk.pnlAtoms * 1_000n, 6))
            : markUsable
              ? (Number(mark.price) - Number(position.entryPrice)) * size
              : null;

          let marginUsed: string | null = null;
          let liquidation: string | null = null;
          const entryEstimate = positionEntryEstimate(
            position,
            settings,
            limits.get(position.market),
            priceDecimals,
          );
          if (entryEstimate) {
            marginUsed = entryEstimate.initialMargin;
            liquidation = entryEstimate.liquidationPrice;
          }
          const liquidationShown = risks
            ? liquidationCell(risk, priceDecimals)
            : {
                value:
                  liquidation !== null ? formatDecimal(liquidation, priceDecimals) : UNAVAILABLE,
                title: `Estimate: a ${percentOfBps(limits.get(position.market)?.mmBps ?? MAINTENANCE_MARGIN_BPS)} maintenance margin, computed on this device. Not confirmed by the exchange.`,
              };

          const margined = margin.position(position.market);
          const resting = marketExposure(position.market, position.size, openOrders);
          const isolatedTarget =
            margined?.mode === "isolated" && settings
              ? {
                  market: position.market,
                  name: marketDisplayName(position.market),
                  position: margined,
                  mark: markUsable ? mark.price : null,
                  tickSize: settings.tickSize,
                  priceDecimals,
                  quoteSymbol,
                  available: collateral?.available ?? null,
                  initialMarginBps: limits.get(position.market)?.imBps ?? null,
                  openBids: resting.openBids ?? "0",
                  openAsks: resting.openAsks ?? "0",
                }
              : null;
          if (isolatedTarget) marginUsed = isolatedTarget.position.bucketMargin;
          const liquidationLine = isolatedTarget
            ? {
                value: liquidationWords(positionLiquidation(isolatedTarget, 0n), priceDecimals, ""),
                title: ISOLATED_LIQUIDATION_BASIS,
              }
            : liquidationShown;
          const fundingState = settings?.kind === "perp" ? margin.funding(position.market) : null;
          const fundingLine = fundingState
            ? fundingLineFor(
                fundingState,
                position.size,
                markUsable ? mark.price : null,
                quoteSymbol,
              )
            : null;

          const ownRisk = isolatedTarget ? isolatedRisk(isolatedTarget) : null;
          const leverageShown = leverageCell(
            ownRisk
              ? ownRisk.leverage
              : risk
                ? leverageRatio(risk.notionalAtoms, risk.equityAtoms)
                : null,
            settings?.kind === "perp" ? settings.maxLeverage : null,
            ownRisk !== null || risk?.isolated === true,
          );

          return (
            <li
              key={position.market}
              className="bg-surface-raised border-line-subtle rounded-tile fun-card-rule border p-3"
              style={{ boxShadow: positionCardRule(tripwireMood, position.market) }}
            >
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span
                  className={`rounded-tile px-2 py-0.5 text-[12px] font-medium ${
                    long ? "bg-safe/15 text-safe" : "bg-danger/15 text-danger"
                  }`}
                >
                  {long ? "Long" : "Short"}
                </span>
                <span className="text-ink-strong text-[14px] font-medium">
                  {marketDisplayName(position.market)}
                </span>
                <span className="tnum text-dim text-[13px]">
                  {formatDecimal(Math.abs(size), sizeDecimals)}
                  {settings ? ` ${settings.base}` : ""}
                </span>
                <span
                  className="ml-auto text-right"
                  title={
                    risks
                      ? `What this position adds to your equity at the mark. It includes profit already taken by earlier partial closes and funding already settled, and leaves out fees and funding not yet settled.`
                      : undefined
                  }
                >
                  <span className="text-faint block text-[11px]">
                    {risks ? "Position P&L" : "Unrealised P&L"}
                  </span>
                  <span
                    className={`tnum text-[15px] font-medium ${
                      unrealised === null
                        ? "text-faint"
                        : unrealised >= 0
                          ? "text-safe"
                          : "text-danger"
                    }`}
                  >
                    {unrealised !== null
                      ? `${unrealised > 0 ? "+" : ""}${formatMoney(unrealised, quoteSymbol)}`
                      : "Price unavailable"}
                  </span>
                </span>
              </div>
              <dl className="tnum mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 text-[13px] sm:grid-cols-4">
                <PositionStat
                  label={risks ? "Break-even" : "Entry"}
                  title={
                    risks
                      ? "The price at which this position's own cash flow nets to zero. It equals your average entry only while the position has never been reduced and no funding has been settled."
                      : undefined
                  }
                  value={
                    risks
                      ? risk?.breakEven != null
                        ? formatDecimal(
                            fromFixedPoint(risk.breakEven, priceDecimals),
                            priceDecimals,
                          )
                        : UNAVAILABLE
                      : formatDecimal(position.entryPrice, priceDecimals)
                  }
                />
                <PositionStat
                  label="Mark"
                  value={markUsable ? formatDecimal(mark!.price, priceDecimals) : UNAVAILABLE}
                />
                <PositionStat
                  label="Margin used (est.)"
                  value={marginUsed !== null ? formatMoney(marginUsed, quoteSymbol) : UNAVAILABLE}
                />
                <PositionStat
                  label="Liquidation (est.)"
                  title={liquidationLine.title}
                  value={liquidationLine.value}
                />
                {(risk || ownRisk) && (
                  <PositionStat
                    label="Leverage"
                    title={leverageShown.title}
                    value={leverageShown.value}
                  />
                )}
              </dl>
              {isolatedTarget && <IsolatedMarginLine target={isolatedTarget} adapter={margin} />}
              {fundingLine && <p className="text-dim tnum mt-2 text-[12px]">{fundingLine}</p>}
              {ownRisk && <IsolatedLiquidationHelp move={ownRisk.move} level={ownRisk.level} />}
              {risk && !ownRisk && !risk.isolated && (
                <PositionLiquidationHelp
                  move={risk.move}
                  level={room?.kind === "known" ? room.level : null}
                  safeCutFor={safeCutFor}
                  onReduceBy={(cut) => onReduce(position, cut)}
                />
              )}
              {closure && <HoldingThroughClose closure={closure} now={now} />}
              {ahead && settings && (
                <EarningsAhead
                  ahead={ahead}
                  marketName={settings.name}
                  tradable={sessionAt(settings, now).open}
                  safeCutFor={safeCutFor}
                  onReduceBy={(cut) => onReduce(position, cut)}
                />
              )}
              {triggers && (
                <TriggerRow
                  position={position}
                  settings={settings}
                  controls={triggers}
                  onEdit={() => setEditingMarket(position.market)}
                />
              )}
              {settlesAt !== undefined ? (
                <p role="status" className="text-warning mt-3 text-[12px]">
                  {windDownText(settlesAt)}
                </p>
              ) : (
                <div className="mt-3 flex gap-2">
                  <button
                    type="button"
                    className={`${btnGhost} flex-1 text-[12px]`}
                    disabled={upgradePaused}
                    onClick={() => onReduce(position)}
                  >
                    Reduce
                  </button>
                  <button
                    type="button"
                    className={`${btnGhost} flex-1 text-[12px]`}
                    disabled={upgradePaused}
                    onClick={() => onClose(position)}
                  >
                    Close position
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

export const UNREADABLE_EXPOSURE_NOTE =
  "This account holds a position or order in a market this terminal does not trade. Its size, margin and liquidation price cannot be shown, so those figures are unknown and orders that could add risk are off. You can still close positions here.";

function UnreadableExposureNote() {
  return (
    <p role="alert" className="text-warning mb-2 text-[12px]">
      {UNREADABLE_EXPOSURE_NOTE}
    </p>
  );
}

function PositionStat({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <div title={title}>
      <dt className="text-faint text-[11px]">{label}</dt>
      <dd className={title ? "text-ink underline decoration-dotted" : "text-ink"}>{value}</dd>
    </div>
  );
}

function EmptyState({ title, hint }: { title: string; hint: string }) {
  return (
    <div className="flex min-h-[96px] flex-col items-center justify-center gap-1 px-4 py-4 text-center">
      <p className="text-ink text-[13px] font-medium">{title}</p>
      <p className="text-faint text-[12px]">{hint}</p>
    </div>
  );
}

function isExpired(order: OpenOrder, now: number): boolean {
  return typeof order.expiresAtMs === "number" && now > order.expiresAtMs;
}

function OpenOrdersTable({
  openOrders,
  marketSettings,
  now,
  onCancel,
  cancellingOrderIds,
}: {
  openOrders: OpenOrder[];
  marketSettings: MarketSettingsLookup;
  now: number;
  onCancel: ((market: string, orderId: string) => void) | null;
  cancellingOrderIds: ReadonlySet<string>;
}) {
  const upgradePaused = useUpgradePaused();
  if (openOrders.length === 0) {
    return (
      <EmptyState
        title="No open orders"
        hint="Orders that are still waiting to fill show up here, and you can cancel them."
      />
    );
  }
  return (
    <>
      {onCancel && <UpgradePausedLine className="mb-2" />}
      <table className="tnum w-full text-left text-[13px]">
        <thead className="text-faint text-[11px] uppercase">
          <tr>
            <th className="font-normal">Market</th>
            <th className="font-normal">Side</th>
            <th className="font-normal">Type</th>
            <th className="font-normal">Price</th>
            <th className="font-normal">Remaining</th>
            <th className="font-normal">Expires</th>
            <th className="font-normal"></th>
          </tr>
        </thead>
        <tbody>
          {openOrders.map((order) => {
            const settings = marketSettings(order.market);
            return (
              <tr key={order.orderId} className="border-line-subtle border-t">
                <td className="py-1.5">{marketDisplayName(order.market)}</td>
                <td className={order.side === "buy" ? "text-safe" : "text-danger"}>
                  {order.side === "buy" ? "buy" : "sell"}
                </td>
                <td className="text-dim">{order.type}</td>
                <td>
                  {order.price
                    ? formatDecimal(order.price, settings ? shownPriceDecimals(settings) : 2)
                    : UNAVAILABLE}
                </td>
                <td>
                  {formatDecimal(order.remainingSize, settings ? sizeDecimalsOf(settings) : 4)}
                </td>
                <td
                  className={isExpired(order, now) ? "text-warning" : "text-faint"}
                  title={
                    isExpired(order, now)
                      ? "This order has expired. It still holds its margin until it is cancelled."
                      : "When the order's own expiry passes"
                  }
                >
                  {order.expiresAtMs === undefined
                    ? UNAVAILABLE
                    : order.expiresAtMs === null
                      ? "Never"
                      : formatTimeLeft(order.expiresAtMs, now)}
                </td>
                <td className="py-1.5 text-right">
                  {onCancel && (
                    <button
                      type="button"
                      className={`${btnGhost} px-2 text-[11px]`}
                      disabled={upgradePaused || cancellingOrderIds.has(order.orderId)}
                      onClick={() => onCancel(order.market, order.orderId)}
                    >
                      {cancellingOrderIds.has(order.orderId)
                        ? "Cancelling…"
                        : `Cancel #${order.orderId}`}
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}

function FillsTable({
  fills,
  marketSettings,
}: {
  fills: OwnFillRecord[];
  marketSettings: MarketSettingsLookup;
}) {
  if (fills.length === 0) {
    return (
      <EmptyState
        title="No fills yet"
        hint="Your trades from this visit appear here as they fill."
      />
    );
  }
  return (
    <table className="tnum w-full text-left text-[13px]">
      <thead className="text-faint text-[11px] uppercase">
        <tr>
          <th className="font-normal">Market</th>
          <th className="font-normal">Side</th>
          <th className="font-normal">Price</th>
          <th className="font-normal">Size</th>
          <th className="font-normal">Time</th>
        </tr>
      </thead>
      <tbody>
        {fills.map((fill) => {
          const settings = marketSettings(fill.market);
          return (
            <tr key={fill.sequence} className="border-line-subtle border-t">
              <td className="py-1.5">{marketDisplayName(fill.market)}</td>
              <td className={fill.side === "buy" ? "text-safe" : "text-danger"}>
                {fill.side === "buy" ? "buy" : "sell"}
                {fill.exit && <span className="text-dim"> · {TRIGGER_NAME[fill.exit]}</span>}
              </td>
              <td>{formatDecimal(fill.price, settings ? shownPriceDecimals(settings) : 2)}</td>
              <td>{formatDecimal(fill.size, settings ? sizeDecimalsOf(settings) : 4)}</td>
              <td>{formatClockTime(new Date(fill.timestampMs))}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function BalancesTable({
  balances,
  collateral,
  quoteSymbol,
  onTransfer,
  now,
}: {
  balances: Balance[];
  collateral: Balance | null;
  quoteSymbol: string;
  onTransfer: TransferFn | null;
  now: number;
}) {
  const rows = [
    ...(collateral
      ? [
          {
            ...collateral,
            label: collateral.asset
              ? `${collateral.asset} (perpetuals collateral)`
              : "Perpetuals collateral",
            quote: true,
          },
        ]
      : []),
    ...balances.map((balance) => ({
      ...balance,
      label: balance.asset,
      quote: !!quoteSymbol && balance.asset === quoteSymbol,
    })),
  ];
  if (rows.length === 0) {
    return (
      <EmptyState
        title="No balances yet"
        hint="Once your account is open and funded, your USDC shows up here."
      />
    );
  }
  const amount = (value: string, quote: boolean) =>
    quote ? formatMoney(value, quoteSymbol) : formatDecimal(value, 6);
  const availableCell = (row: (typeof rows)[number]) =>
    availableLabel(row, (value) => amount(value, row.quote), now);
  return (
    <>
      <table className="tnum w-full text-left text-[13px]">
        <thead className="text-faint text-[11px] uppercase">
          <tr>
            <th className="font-normal">Asset</th>
            <th className="font-normal">Available</th>
            <th className="font-normal">Reserved</th>
            <th className="font-normal">Total</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.label} className="border-line-subtle border-t">
              <td className="py-1.5">{row.label}</td>
              <td>{availableCell(row)}</td>
              <td>{isAvailableUnknown(row, now) ? "-" : amount(row.reserved, row.quote)}</td>
              <td>{amount(row.total, row.quote)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {onTransfer && collateral && <UpgradePausedLine className="mt-2" />}
      {onTransfer && collateral && (
        <TransferControl
          onTransfer={onTransfer}
          collateral={collateral}
          spot={balances.find((balance) => balance.asset === quoteSymbol) ?? null}
          quoteSymbol={quoteSymbol}
        />
      )}
    </>
  );
}

function MarginTable({
  positions,
  collateral,
  marksByMarket,
  now,
  marketSettings,
  quoteSymbol,
  limits,
  exposureUnreadable,
  margin,
}: {
  positions: Position[];
  collateral: Balance | null;
  marksByMarket: Record<string, { price: string; time: number } | null>;
  now: number;
  marketSettings: MarketSettingsLookup;
  quoteSymbol: string;
  limits: ReadonlyMap<string, MarketLimits>;
  exposureUnreadable: boolean;
  margin: MarginAdapter;
}) {
  const unpricedNote = useNextLayout() ? ` ${UNPRICED_NOTE}` : "";
  const markOf = freshMarkLookup(marksByMarket, now);
  const marginOf = marginLookup(margin, marketSettings);
  const risks = exposureUnreadable
    ? unknownPositionRisks(positions)
    : positionRisks(positions, collateral?.total ?? null, markOf, marginOf);
  const perpPositions = positions.filter((position) => {
    const settings = marketSettings(position.market);
    return Number(position.size) !== 0 && settings?.kind === "perp";
  });
  if (perpPositions.length === 0) {
    if (exposureUnreadable) return <UnreadableExposureNote />;
    return (
      <EmptyState
        title="No margin in use"
        hint="Margin is the collateral held against an open position. It appears here once you have one."
      />
    );
  }
  const accountLeverageShown = leverageCell(risks ? accountLeverage(risks) : null, null, false);
  const crossOpen = crossPositions(positions, marginOf);
  const room = roomOf(
    risks,
    exposureUnreadable,
    crossOpen,
    collateral,
    markOf,
    limits,
    marketSettings,
  );
  const noted = limits.get(perpPositions[0].market);
  const noteFee = percentOfBps(noted?.takerFeeBps ?? ASSUMED_TAKER_FEE_BPS);
  const noteMaintenance = percentOfBps(noted?.mmBps ?? MAINTENANCE_MARGIN_BPS);
  return (
    <>
      {exposureUnreadable && <UnreadableExposureNote />}
      {room && (
        <div className="mb-3">
          <RoomLine
            room={room}
            quoteSymbol={quoteSymbol}
            withNote
            isolatedLeftOut={perpPositions.some(
              (position) => marginOf(position.market).mode === "isolated",
            )}
          />
        </div>
      )}
      <table className="tnum w-full text-left text-[13px]">
        <thead className="text-faint text-[11px] uppercase">
          <tr>
            <th className="pr-3 font-normal">Market</th>
            <th className="pr-3 font-normal">Margin at max leverage (est.)</th>
            <th className="font-normal">
              {risks ? "Est. liquidation" : "Closest est. liquidation"}
            </th>
          </tr>
        </thead>
        <tbody>
          {perpPositions.map((position) => {
            const settings = marketSettings(position.market);
            if (!settings) return null;
            // sim-noirwire does not report the margin actually posted for an
            // existing position, only its size and entry price, so the
            // leverage behind it is unknown; this shows the closest
            // (most conservative) estimate, at the market's maximum leverage.
            const display = positionEntryEstimate(
              position,
              settings,
              limits.get(position.market),
              shownPriceDecimals(settings),
            );
            if (!display) return null;
            return (
              <tr key={position.market} className="border-line-subtle border-t">
                <td className="py-1.5 pr-3">{marketDisplayName(position.market)}</td>
                <td className="pr-3">{formatMoney(display.initialMargin, quoteSymbol)}</td>
                <td>
                  {risks
                    ? liquidationCell(risks.get(position.market), shownPriceDecimals(settings))
                        .value
                    : display.liquidationPrice
                      ? formatDecimal(display.liquidationPrice, shownPriceDecimals(settings))
                      : UNAVAILABLE}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {risks && crossOpen.length > 0 && (
        <p className="text-dim tnum mt-2 text-[13px]" title={accountLeverageShown.title}>
          Account leverage{" "}
          <span className="text-ink underline decoration-dotted">{accountLeverageShown.value}</span>
        </p>
      )}
      <p className={`${sectionLabel} mt-2`}>Estimate, not a guarantee</p>
      <p className="text-faint mt-1 text-[11px] leading-relaxed">
        {risks
          ? `Liquidation prices use your collateral, every position that is not isolated and each market's own maintenance margin; an isolated position's uses its own margin alone. They are worked out on this device. ${FUNDING_NOTE}${unpricedNote} Margin at max leverage assumes a ${noteFee} trading fee. The exchange decides the real threshold.`
          : `These figures are worked out on this device from your entry price. They assume a ${noteMaintenance} maintenance margin as the liquidation threshold and a ${noteFee} trading fee. The exchange decides the real threshold.`}
      </p>
    </>
  );
}
