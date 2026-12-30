"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { track, trackOnce, type OrderBlockReason } from "@/lib/analytics";
import { failureReasonOf } from "@/lib/failureReason";
import {
  formatDecimal,
  formatFee,
  formatMoney,
  formatRelativeAge,
  UNAVAILABLE,
} from "@/lib/format";
import { ageMs, freshMarkPrice, isStale, STALE_MARK_MS } from "@/lib/market-data/selectors";
import { priceDecimalsOf, shownPriceDecimals, sizeDecimalsOf } from "@/lib/market-data/precision";
import type { MarketInfo } from "@/lib/market-data/types";
import { isMainnetBuild } from "@/lib/network";
import { browserLocalStorage } from "@/lib/wallet";
import { limitSentAsIoc, orderCanRest } from "@/lib/trading/orderType";
import {
  limitLineFor,
  priceAtTick,
  sliderPosition,
  tickSlider,
  type LimitLine,
} from "@/lib/trading/limitLine";
import { needsAcknowledgement, recordAcknowledgement } from "@/lib/trading/realMoneyAck";
import {
  limitsGate,
  limitsGateText,
  UNREADABLE_EXPOSURE_ORDERS_NOTICE,
  type LimitsState,
  offersTestFunds,
  placeLabel,
  sideWord,
  TEST_ONLY_COPY,
  tradeGateLabel,
  walletlessAction,
  type TradeGate,
} from "@/lib/trading/uiRules";
import { fromFixedPoint, parseFixed, toFixedPoint, withoutSign } from "@/lib/trading/decimal";
import { marketOrderBound } from "@/lib/trading/marketBound";
import { displayOrderCost, estimateOrderCost, orderMarginBps } from "@/lib/trading/risk";
import {
  orderFunds,
  keptSettingsBlock,
  marketExposure,
  marketOrdersBlock,
  staleMarkBlocks,
  staleReduceOnlyNotice,
  unknownCollateralBlocks,
} from "@/lib/trading/sizing";
import { closesSoonAt, closingSoonTicketText, sessionAt } from "@/lib/market-data/session";
import { EARNINGS, earningsFor } from "@/lib/market-data/earnings";
import { earningsAhead } from "@/lib/trading/earningsAhead";
import { TicketEarningsNote } from "@/components/EarningsAhead";
import { TicketLiquidationLine } from "@/components/TicketLiquidationLine";
import {
  amountForPercent,
  displayBase,
  estimateTicketLiquidation,
  heldPosition,
  LEVERAGE_STEP,
  leverageLabel,
  liquidationCollateral,
  maxAmount,
  maxSpotSellAmount,
  parseAmount,
  positionRoom,
  sizeFromAmount,
  type LiquidationBacking,
} from "@/lib/trading/ticketSizing";
import {
  backingAvailableText,
  backingConfirmText,
  backingLeftLabel,
  backingOverAmountText,
  backingShortfallText,
  backingUnknownText,
  orderBacking,
} from "@/lib/trading/orderBacking";
import {
  accountTopUpRoom,
  cashAfterMove,
  MARGIN_TOP_UP_LABEL,
  marginLeftNote,
  marginMoveFailedText,
  marginTopUp,
  marginTopUpNote,
  moveOutcomeOf,
  placeWithMarginFirst,
  reviewedMoveProblem,
} from "@/lib/trading/marginTopUp";
import { ALL_CROSS, marginLookup } from "@/lib/trading/positionRisk";
import {
  CLOSING_WHILE_PAUSED_NOTE,
  MARKET_ORDERS_PAUSED_REASON,
  NON_RESTING_ORDERS_PAUSED_REASON,
  pauseStopsOrder,
  TRADING_PAUSED_NOTICE,
} from "@/lib/trading/tradingHealth";
import type { PlacedOrderOutcome } from "@/lib/trading/useTrading";
import type { UnknownHold } from "@/lib/rollup/accountMemory";
import { OrderOutcomeUnknownError } from "@/lib/trading/unknownOutcome";
import { userMessageLine } from "@/lib/userMessage";
import {
  describeFieldError,
  markMovedMaterially,
  priceOutsideBand,
  validateOrder,
} from "@/lib/trading/validation";
import { needsSpotTransfer } from "@/lib/trading/spotTransfer";
import {
  availableLabel,
  isAvailableUnknown,
  transferableAmount,
} from "@/lib/trading/balanceDisplay";
import type {
  Balance,
  FundOutcome,
  MarketLimits,
  NewOrderInput,
  OpenOrder,
  Position,
  Side,
  SpotAssets,
  TriggerKind,
} from "@/lib/trading/types";
import { marketDisplayName } from "@/lib/market-data/displayName";
import type { OrderDescriptor } from "@/components/WitnessRail";
import type { TriggerApplyResult, TriggerStep } from "@/components/hooks/usePositionTriggers";
import { ConfirmOrderDialog, RealMoneyDialog, type FrozenOrder } from "@/components/OrderDialogs";
import { MaxLossLine, TicketExits } from "@/components/TicketExits";
import { TicketExitList } from "@/components/TicketExitList";
import { useNextLayout, useUpgradePaused } from "@/components/UpgradePause";
import { FillLimitNotice } from "@/components/FillLimitNotice";
import {
  fillableSize,
  fillLimitRest,
  makersPerOrder,
  restPrefill,
  type RestPrefill,
} from "@/lib/trading/fillLimit";
import { MOVING_PAUSED } from "@/lib/rollup/layout";
import {
  addExitRow,
  allowsExitList,
  DEFAULT_EXIT_CAPABILITY,
  exitListNotice,
  ladderRoom,
  ladderRows,
  ticketExitListView,
  type ExitCapability,
  type ExitRow,
  type SendableExit,
  type ExitRowSize,
} from "@/lib/trading/exitList";
import { carriedExitReports } from "@/lib/trading/orderExits";
import { MarginModeControl } from "@/components/MarginModeControl";
import { MARGIN_NOT_AVAILABLE, type MarginAdapter } from "@/lib/trading/marginAdapter";
import { SESSION_NOT_AVAILABLE, type SessionAdapter } from "@/lib/trading/sessionAdapter";
import {
  listedSessionUnder,
  sessionDecision,
  sessionNoticeText,
  windDownText,
} from "@/lib/trading/sessionOrders";
import {
  editExitInput,
  exitsNotice,
  liquidationRoomLoss,
  NO_EXIT_INPUTS,
  planExitsAfterOrder,
  settledPlaceResult,
  ticketExitsView,
  UNKNOWN_OUTCOME_NOTE,
  type ExitInputs,
  type ExitsNotice,
} from "@/lib/trading/ticketExits";
import { DEFAULT_TRIGGER_SLIPPAGE_BPS, TRIGGER_NAME } from "@/lib/trading/triggers";
import { OrderSummary, type SummaryRow } from "@/components/OrderSummary";
import { PriceForSizeLine } from "@/components/PriceForSizeLine";
import type { PriceCurve } from "@/lib/market-data/curve";
import { QUOTE_DISPLAY_DECIMALS } from "@/lib/trading/priceForSize";
import { ticketSizePrice, type TicketSize } from "@/lib/trading/ticketSizePrice";
import { ticketFundingText } from "@/lib/trading/fundingRate";
import { TransferControl, type TransferFn } from "@/components/TransferControl";
import {
  btnDanger,
  btnGhost,
  btnPrimary,
  btnSafe,
  input,
  rangeBrand,
} from "@/components/ui/styles";

export const BOUND_MOVED_NOTE =
  "The market moved, so the worst price changed. Check the new price before you confirm.";

export const CLOSING_ONLY_NOTICE =
  "Price service unreachable. Only orders that close a position can be placed until it is back.";

const EXIT_ERROR_REASON = "Fix the take profit or stop loss, or clear it.";

const PERCENT_SHORTCUTS = [25, 50, 100];
const GOOD_FOR_OPTIONS = [
  { value: "untilCancelled", label: "Until cancelled" },
  { value: "1m", label: "1 minute" },
  { value: "1h", label: "1 hour" },
] as const;

/** How long a reason must stay on screen before it counts, so a reason that flashes while typing is not counted. */
const BLOCK_SETTLED_MS = 2_000;

/** The later of the time the form last rendered at and the clock now, for a check made when an order is sent. */
function clockNow(rendered: number): number {
  return Math.max(rendered, Date.now());
}

type ReasonTone = "neutral" | "warning" | "error";

const REASON_TONE_CLASS: Record<ReasonTone, string> = {
  neutral: "text-dim",
  warning: "text-warning",
  error: "text-danger",
};

function fixedPointOrZero(text: string): bigint {
  return parseFixed(text) ?? 0n;
}

/**
 * A dock row's "Close" (reduce-only, full size, submits through the usual
 * confirmation) or "Reduce" (prefills only) request. `requestId` always
 * changes so a second click with identical values still re-triggers the
 * effect below.
 */
export interface PrefillRequest {
  market: string;
  side: Side;
  size: string;
  reduceOnly: boolean;
  submit: boolean;
  requestId: number;
}

/** A reduce-only request against `position`, on its closing side, for `size`: the whole position unless given. */
export function reduceOnlyPrefill(
  position: Position,
  submit: boolean,
  requestId: number,
  size: string = withoutSign(position.size),
): PrefillRequest {
  return {
    market: position.market,
    side: position.size.trim().startsWith("-") ? "buy" : "sell",
    size,
    reduceOnly: true,
    submit,
    requestId,
  };
}

export function OrderEntry({
  market,
  mark,
  now,
  hasWallet,
  walletReady,
  walletLocked,
  balances,
  collateral,
  accountError,
  accountLoaded,
  onOrderUnknown,
  unknownHold,
  onClearUnknownHold,
  position,
  openOrders,
  onCreateWallet,
  onFund,
  grantAlreadyUsed,
  noFaucet,
  quoteSymbol,
  placeOrder,
  onOrderPlaced,
  onTransferToSpot,
  supportsGoodFor,
  placeOrderPending,
  closingOnly = false,
  prefillRequest,
  spotAssets,
  compact,
  lastOrderStatus,
  ownerAddress,
  setup,
  gate,
  makersListed,
  limits,
  limitsState = "ready",
  exposureUnreadable = false,
  otherCrossPositions = false,
  tradingPaused = false,
  viewOnly = false,
  onLimitLineChange,
  onRequestDeposit = null,
  priceCurve = null,
  onSizeChange,
  applyExits = null,
  announceExits = null,
  exitCapability = DEFAULT_EXIT_CAPABILITY,
  margin = MARGIN_NOT_AVAILABLE,
  session = SESSION_NOT_AVAILABLE,
}: {
  /** Where this market's trading session comes from; the ticket says nothing about sessions it does not hold, and falls back to the listed session. */
  session?: SessionAdapter;
  /** How many take profits and stop losses the exchange takes on one position. At one of each the ticket offers the single pair; above one it offers a list of rows. */
  exitCapability?: ExitCapability;
  /** Where this market's margin mode and its limits on changing it come from; the ticket shows no mode switch while it has none. */
  margin?: MarginAdapter;
  /** Shows how setting the exits came out wherever the trader is, since a switch of market closes this ticket before the answer arrives. */
  announceExits?: ((market: string, lines: string[], failure: string | null) => void) | null;
  /** Sets a take profit and stop loss on the position an opening order created, through the same path the positions list uses. Null where they cannot be set: the ticket then offers none. */
  applyExits?: ((market: string, steps: TriggerStep[]) => Promise<TriggerApplyResult>) | null;
  /** The house maker's shown prices for this market, null while there are none to trust: the ticket then says nothing about them. */
  priceCurve?: PriceCurve | null;
  /** Told the ticket's size whenever it changes, null while there is none. */
  onSizeChange?: (size: TicketSize | null) => void;
  /** Given only where deposits are open: with no funds on mainnet the primary button then opens the deposit form. */
  onRequestDeposit?: (() => void) | null;
  /** Told the draft limit price and side while the form is a limit order with a valid price, null otherwise; the chart draws it. */
  onLimitLineChange?: (line: LimitLine | null) => void;
  market: MarketInfo | undefined;
  mark: { price: string; time: number } | null;
  now: number;
  hasWallet: boolean;
  walletReady: boolean;
  /** An encrypted wallet is kept on this device but not unlocked: never offer to create another over it. */
  walletLocked: boolean;
  balances: Record<string, Balance>;
  /** The separate perpetuals collateral account. `undefined` in dev mode. */
  collateral?: Balance;
  /** The account could not be read: balances are unknown, not zero. Trading and funding are off until it can. */
  accountError: string | null;
  /** The account has been read successfully at least once: until then its balances are unknown, not zero. */
  accountLoaded: boolean;
  /** An order may have reached the venue with no way to learn its result: the draft and secret are held here by the parent. */
  onOrderUnknown: (descriptor: OrderDescriptor, hold: UnknownHold) => void;
  /** Such an order is still unresolved for this market: no other order is accepted until it is proven or cleared. */
  unknownHold: { clearableAtMs: number } | null;
  onClearUnknownHold: () => void;
  position: Position | null;
  /** The trader's resting orders; those on this market count toward the margin an order adds. */
  openOrders?: OpenOrder[];
  onCreateWallet: () => void;
  onFund: () => Promise<FundOutcome>;
  /**
   * This wallet has already asked for its one-time grant, on this browser
   * or (learned from an `alreadyFunded` answer) elsewhere. Never offer the
   * grant action or an "already received" notice again once this is true;
   * show "Grant used" in the account details instead, whatever the current
   * balance is.
   */
  grantAlreadyUsed: boolean;
  /** The service said this deployment hands out no test funds: the grant action is never offered again on this page. */
  noFaucet: boolean;
  /** The quote token's name as the venue gives it (nUSD, USDC); empty while not yet known. */
  quoteSymbol: string;
  placeOrder: (input: NewOrderInput) => Promise<PlacedOrderOutcome>;
  onOrderPlaced: (outcome: PlacedOrderOutcome, descriptor: OrderDescriptor) => void;
  /** Present only in rollup mode, where collateral and spot are separate balances. */
  onTransferToSpot: TransferFn | null;
  /** Rollup limit orders can carry their own expiry (RULES.md section 4); dev-mode orders cannot. */
  supportsGoodFor: boolean;
  /**
   * An order in this market is still being checked with the venue (rollup
   * mode, 0.3.1): blocks resubmitting the same intent (this button) until
   * it clears, without blocking cancel or transfer - those lend a different
   * order-key slot.
   */
  placeOrderPending: boolean;
  /** The market settings on screen are the ones this browser kept, not live ones: only an order that cannot grow a position may be placed, so no margin is ever estimated from settings that may have changed. */
  closingOnly?: boolean;
  /** A dock row's Close/Reduce request for this market; applied once per `requestId`, ignored for any other market (switching markets remounts this component via its own `key`, so a stale request for a market just left behind can never apply here). */
  prefillRequest?: PrefillRequest | null;
  /** The balance names of this spot market's two tokens, as the venue's own deployment description gives them. Absent for a perp and in dev mode, where the market's own base and quote names are the balance names. */
  spotAssets?: SpotAssets;
  /** Phone only: the ticket sits in the page flow in a card instead of filling a scrolling panel. */
  compact?: boolean;
  /** The last order's outcome, shown directly under the submit button. */
  lastOrderStatus?: ReactNode;
  /** The connected owner's address; the real-money acknowledgement is remembered under it. Empty with no wallet. */
  ownerAddress: string;
  /** Mainnet: the account and trading-keys setup, shown above the form. */
  setup?: ReactNode;
  /** Mainnet: why no order can be placed yet (account not open, keys not ready). */
  gate: TradeGate | null;
  /** This market lets only listed makers rest orders: a Limit is sent as immediate-or-cancel. */
  makersListed: boolean;
  /** This market's ratios, price band and minimums as its account states them; undefined until the session has read them, when the estimates assume defaults and the band and minimum checks wait for the program. */
  limits?: MarketLimits;
  /** Whether the read of those limits is still running or has failed. On mainnet no order is reviewed or sent without them. */
  limitsState?: LimitsState;
  /** The account holds exposure in a market this terminal cannot read: orders that could add risk are off. */
  exposureUnreadable?: boolean;
  /** The account holds a cross position in another market: a cross order's liquidation price depends on that position too. Isolated positions never touch it. */
  otherCrossPositions?: boolean;
  /** The market maker has no quotes up: only an order that can rest is accepted, and the ticket says so. Null when trading is not known to be paused. */
  tradingPaused?: boolean;
  /** The market is listed and charted here but cannot be traded through this terminal: no order is sent, and the ticket says so. */
  viewOnly?: boolean;
}) {
  const mainnet = isMainnetBuild();
  const testCopy = mainnet ? null : TEST_ONLY_COPY;
  const upgradePaused = useUpgradePaused();
  const nextLayout = useNextLayout();
  const isPerp = market?.kind === "perp";
  const [side, setSide] = useState<Side>("buy");
  const [orderType, setOrderType] = useState<"market" | "limit">("market");
  const [amountText, setAmountText] = useState("");
  // A size typed (or prefilled by a dock Close/Reduce) in the market's own
  // units; while set, it replaces the size derived from amount and leverage.
  const [quantityOverride, setQuantityOverride] = useState<string | null>(null);
  const [priceOverride, setPriceOverride] = useState<string | null>(null);
  const [leverage, setLeverage] = useState(1);
  const [reduceOnly, setReduceOnly] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [funding, setFunding] = useState(false);
  const [fundMessage, setFundMessage] = useState<string | null>(null);
  // On a real network, a brand-new account's first read can lag several
  // seconds behind its own grant transaction landing (the account has to
  // actually propagate before a read sees it) - set the moment a grant is
  // confirmed, cleared once a real balance shows up or after a bounded
  // wait, so "0.00 nUSD" is never shown for an account that is in fact
  // funded and simply not visible yet.
  const [confirmingFund, setConfirmingFund] = useState(false);
  const confirmingFundTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [showConfirm, setShowConfirm] = useState(false);
  const [frozen, setFrozen] = useState<FrozenOrder | null>(null);
  const [openAfterPrefill, setOpenAfterPrefill] = useState(false);
  const [showAck, setShowAck] = useState(false);
  const [ackedBy, setAckedBy] = useState<string | null>(null);
  const [boundNote, setBoundNote] = useState<string | null>(null);
  const [exitsOpen, setExitsOpen] = useState(false);
  const [exitInputs, setExitInputs] = useState<ExitInputs>(NO_EXIT_INPUTS);
  const [protectMe, setProtectMe] = useState(false);
  const [exitRows, setExitRows] = useState<ExitRow[]>([]);
  const nextExitRowId = useRef(0);
  const [frozenExits, setFrozenExits] = useState<Record<TriggerKind, string | null> | null>(null);
  const [frozenCarried, setFrozenCarried] = useState<SendableExit[] | null>(null);
  const [exitNotes, setExitNotes] = useState<string[]>([]);
  const [marginNote, setMarginNote] = useState<string | null>(null);
  const [restToSend, setRestToSend] = useState<{
    ended: { filled: string; rest: string };
    prefill: RestPrefill;
  } | null>(null);
  const submittingRef = useRef(false);
  const amountInputRef = useRef<HTMLInputElement>(null);
  const priceInputRef = useRef<HTMLInputElement>(null);
  const appliedPrefillIdRef = useRef<number | null>(null);

  // Applies a dock row's Close/Reduce request once per `requestId`. Scoped
  // to this exact market: a market switch remounts this component (its
  // `key` is the market id), so a request meant for the market just left
  // can never leak into the freshly-mounted form for the new one.
  // Syncing this form's state to an external request (a dock row's
  // Close/Reduce click) is exactly the documented case for an effect, not
  // a derived-state anti-pattern; it cannot be done during render since it
  // reacts to a prop set by a sibling component's own event handler.
  useEffect(() => {
    if (!prefillRequest || !market || prefillRequest.market !== market.id) return;
    if (appliedPrefillIdRef.current === prefillRequest.requestId) return;
    appliedPrefillIdRef.current = prefillRequest.requestId;
    setOrderType("market");
    setSide(prefillRequest.side);
    setQuantityOverride(prefillRequest.size);
    setAmountText("");
    setPriceOverride(null);
    setReduceOnly(prefillRequest.reduceOnly);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (prefillRequest.submit) setOpenAfterPrefill(true);
  }, [prefillRequest, market]);

  const priceDecimals = market ? priceDecimalsOf(market) : 2;
  const shownDecimals = market ? shownPriceDecimals(market) : 2;
  const sizeDecimals = market ? sizeDecimalsOf(market) : 4;

  const defaultBoundPrice = useMemo(() => {
    if (!mark || !market) return "";
    const base = Number(mark.price);
    if (!Number.isFinite(base)) return "";
    if (orderType === "market") {
      try {
        return marketOrderBound({
          markPrice: mark.price,
          side,
          tick: market.tickSize,
          priceDecimals,
          bandBps: limits?.bandBps,
          reduceOnly: isPerp && reduceOnly,
        });
      } catch {
        return "";
      }
    }
    // Limit: default to a plausible resting price on the passive side of
    // the mark (a buy below it, a sell above it), tick-aligned, so the
    // field never opens on an off-tick test fixture or a price that would
    // simply cross the spread and fill at once.
    const passive = side === "buy" ? base * 0.995 : base * 1.005;
    const tick = Number(market.tickSize);
    const aligned = tick > 0 ? Math.round(passive / tick) * tick : passive;
    return aligned.toFixed(priceDecimals);
  }, [orderType, mark, side, market, priceDecimals, limits, isPerp, reduceOnly]);
  const priceText = priceOverride ?? defaultBoundPrice;
  const tickSize = market ? Number(market.tickSize) : NaN;
  const markNumber = mark ? Number(mark.price) : NaN;
  const crossingBand = limits ? { side, bandBps: limits.bandBps } : undefined;
  const slider = tickSlider(markNumber, tickSize, crossingBand);
  const limitLine = limitLineFor({
    orderType,
    priceText,
    side,
    mark: markNumber,
    bandBps: limits?.bandBps,
  });
  const linePrice = limitLine?.price ?? null;
  const lineSide = limitLine?.side ?? null;
  useEffect(() => {
    onLimitLineChange?.(
      linePrice === null || lineSide === null ? null : { price: linePrice, side: lineSide },
    );
  }, [onLimitLineChange, linePrice, lineSide]);
  useEffect(() => () => onLimitLineChange?.(null), [onLimitLineChange]);

  const baseUnit = spotAssets?.base ?? market?.base ?? "";
  const baseName = displayBase(baseUnit);
  const quoteUnit = spotAssets?.quote ?? quoteSymbol;
  const money = (value: string) => formatMoney(value, quoteUnit);
  const quoteBalance = balances[quoteUnit];
  const availableBase = balances[baseUnit]?.available ?? "0";
  // A perp order draws on the separate collateral account (RULES.md section
  // 6), not the spot quote balance; dev mode has no such split, so there
  // `collateral` is undefined and the spot balance is the only figure.
  // The collateral's available figure was priced from the marks of every
  // market with exposure; once any of them goes stale it is unknown, whatever
  // market is selected here.
  const availableUnknown = isPerp && isAvailableUnknown(collateral, now);
  const availableQuote =
    isPerp && collateral
      ? availableUnknown
        ? "0"
        : collateral.available
      : (quoteBalance?.available ?? "0");

  useEffect(() => {
    if (confirmingFund && Number(availableQuote) > 0) {
      // Syncing to an external signal (the venue's own balance finally
      // showing up) is the documented case for an effect.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setConfirmingFund(false);
      if (confirmingFundTimeoutRef.current) clearTimeout(confirmingFundTimeoutRef.current);
    }
  }, [confirmingFund, availableQuote]);

  const markStale = isStale(mark?.time, now, STALE_MARK_MS);
  const markAge = ageMs(mark?.time, now);
  const [goodFor, setGoodFor] = useState<NewOrderInput["goodFor"]>("untilCancelled");
  const [showTransfer, setShowTransfer] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const isSpotSell = !isPerp && side === "sell";
  const effectiveLeverage =
    isPerp && market ? Math.min(Math.max(leverage, 1), market.maxLeverage) : 1;
  // The price the amount is sized at: the mark for a market order, the typed
  // price for a limit. The price field's value on a market order is only the
  // worst-case bound the order may fill at.
  const referencePrice = orderType === "market" ? (mark?.price ?? "") : priceText;

  const derivedQuantity = market
    ? sizeFromAmount({
        amount: amountText,
        leverage: effectiveLeverage,
        price: referencePrice,
        lotSize: market.lotSize,
      })
    : "";
  const quantityText = quantityOverride ?? derivedQuantity;

  const exposure = useMemo(() => {
    if (!market || market.kind !== "perp") return undefined;
    return marketExposure(market.id, position?.size ?? "0", openOrders ?? []);
  }, [market, position, openOrders]);

  // An order on an isolated market draws on that market's own margin, never
  // on the account's shared available figure; a cross order the reverse.
  const { backing, flatCash } = useMemo(() => {
    const perpMarket = isPerp ? market : undefined;
    const ownCash = perpMarket ? (margin.marketMargin(perpMarket.id)?.bucketMargin ?? null) : null;
    const marginOf = perpMarket ? marginLookup(margin, () => perpMarket) : ALL_CROSS;
    return {
      flatCash: ownCash,
      backing: orderBacking({
        margin: marginOf(perpMarket?.id ?? ""),
        flatCash: ownCash,
        exposure,
        mark: freshMarkPrice(mark, now),
        imBps: limits?.imBps,
        maxLeverage: market?.maxLeverage ?? 0,
        account: { available: availableQuote, unknown: availableUnknown },
      }),
    };
  }, [isPerp, market, margin, exposure, mark, now, limits, availableQuote, availableUnknown]);
  const ownMarginBacks = backing.source === "ownMargin";
  const backingAvailable = backing.available;
  // An order that adds to an isolated market's own margin may move the rest
  // from the account first; what it may draw on then counts both.
  const topUpRoom = accountTopUpRoom({
    backing,
    account: { available: availableQuote, unknown: availableUnknown },
    reducing: isPerp && reduceOnly,
  });
  const withAccount =
    topUpRoom > 0n ? fromFixedPoint(toFixedPoint(backingAvailable) + topUpRoom, 6) : null;
  const sizingAvailable = withAccount ?? backingAvailable;

  const sizeRoom =
    exposure && limits && !reduceOnly
      ? positionRoom({
          side,
          position: exposure.position,
          openBids: exposure.openBids,
          openAsks: exposure.openAsks,
          positionCap: limits.positionCap,
        })
      : undefined;

  const maxAmountText = useMemo(() => {
    if (!market || !referencePrice) return "0.00";
    if (isSpotSell) return maxSpotSellAmount(availableBase, referencePrice);
    return maxAmount({
      available: sizingAvailable,
      leverage: effectiveLeverage,
      // The venue's margin requirement is always the market's fixed ratio
      // (maxLeverage); the slider only sizes the position, see `orderFunds`.
      maxLeverage: market.maxLeverage,
      boundPrice: priceText || referencePrice,
      refPrice: referencePrice,
      takerFeeBps: limits?.takerFeeBps,
      imBps: limits?.imBps,
      sizeRoom,
    });
  }, [
    market,
    referencePrice,
    isSpotSell,
    availableBase,
    sizingAvailable,
    effectiveLeverage,
    priceText,
    limits,
    sizeRoom,
  ]);

  const sentAsIoc = limitSentAsIoc(orderType, makersListed, isPerp && reduceOnly);
  const reduceOnlyLimit = orderType === "limit" && isPerp && reduceOnly;
  const canRest = orderCanRest(orderType, makersListed, isPerp && reduceOnly);
  const closing = isPerp && reduceOnly;
  const pausedBlock = pauseStopsOrder(tradingPaused, { canRest, reduceOnly: closing });
  const pausedReason =
    orderType === "market" ? MARKET_ORDERS_PAUSED_REASON : NON_RESTING_ORDERS_PAUSED_REASON;
  const draft: NewOrderInput | null = market
    ? {
        market: market.id,
        side,
        type: orderType,
        price: priceText,
        size: quantityText,
        reduceOnly: isPerp && reduceOnly ? true : undefined,
        goodFor: supportsGoodFor && canRest ? goodFor : undefined,
      }
    : null;

  const estimate = useMemo(() => {
    if (!market || !referencePrice || !quantityText.trim()) return null;
    try {
      return estimateOrderCost({
        side,
        quantity: quantityText,
        price: referencePrice,
        leverage: isPerp ? market.maxLeverage : 1,
        maxLeverage: market.maxLeverage,
        takerFeeBps: limits?.takerFeeBps,
        maintenanceBps: limits?.mmBps,
      });
    } catch {
      return null;
    }
  }, [market, referencePrice, quantityText, side, isPerp, limits]);

  const estimateDisplay = market && estimate ? displayOrderCost(estimate, shownDecimals) : null;

  const typedQuantity = fixedPointOrZero(quantityText);
  const ticketQuantity = typedQuantity > 0n ? typedQuantity : null;
  const ticketNotional = estimate?.notional ?? null;
  const typedLimitPrice = fixedPointOrZero(priceText);
  const ticketLimitPrice = typedLimitPrice > 0n ? typedLimitPrice : null;
  useEffect(() => {
    onSizeChange?.(
      ticketQuantity !== null && ticketNotional !== null
        ? { side, quantity: ticketQuantity, notional: ticketNotional, limitPrice: ticketLimitPrice }
        : null,
    );
  }, [onSizeChange, side, ticketQuantity, ticketNotional, ticketLimitPrice]);
  useEffect(() => () => onSizeChange?.(null), [onSizeChange]);

  const markPrice = mark?.price;
  const funds = useMemo(() => {
    if (!market || !priceText || !quantityText.trim()) return null;
    try {
      return orderFunds({
        mode: market.kind,
        side,
        quantity: quantityText,
        price: priceText,
        markPrice,
        maxLeverage: market.maxLeverage,
        availableQuote: backingAvailable,
        availableBase,
        exposure,
        reduceOnly: isPerp && reduceOnly,
        imBps: limits?.imBps,
        takerFeeBps: limits?.takerFeeBps,
      });
    } catch {
      return null;
    }
  }, [
    market,
    priceText,
    markPrice,
    quantityText,
    side,
    backingAvailable,
    availableBase,
    exposure,
    isPerp,
    reduceOnly,
    limits,
  ]);

  const topUp = market
    ? marginTopUp({
        backing,
        room: topUpRoom,
        funds,
        leverage: effectiveLeverage,
        imBps: orderMarginBps(limits?.imBps, market.maxLeverage),
      })
    : null;
  const coveringTopUp = topUp?.covers ? topUp : null;

  const staleBlock = staleMarkBlocks({
    markStale,
    isPerp,
    reduceOnly,
    reduceOnlyGrows: funds?.reduceOnlyGrows,
  });
  const staleMarkAllowed = markStale && !staleBlock;
  const closingOnlyBlock = keptSettingsBlock({
    closingOnly,
    isPerp,
    reduceOnly,
    reduceOnlyGrows: funds?.reduceOnlyGrows,
  });
  /** A reduce-only order for the whole position is sent lifted to the market's minimums, which the program trims back to the position, so a small position is not held to them. */
  function closesWholePosition(size: string, reduceOnlyOrder: boolean | undefined): boolean {
    if (!isPerp || !reduceOnlyOrder || !position) return false;
    const held = fixedPointOrZero(withoutSign(position.size));
    return held > 0n && fixedPointOrZero(size) >= held;
  }
  function limitsForOrder(size: string, reduceOnlyOrder: boolean | undefined) {
    if (!limits || !closesWholePosition(size, reduceOnlyOrder)) return limits;
    return { ...limits, minSize: "0", minNotional: "0" };
  }
  function marketForOrder(
    current: MarketInfo,
    size: string,
    reduceOnlyOrder: boolean | undefined,
  ): MarketInfo {
    return closesWholePosition(size, reduceOnlyOrder)
      ? { ...current, minOrderNotional: undefined }
      : current;
  }
  const validation =
    market && draft
      ? validateOrder(
          draft,
          marketForOrder(market, draft.size, draft.reduceOnly),
          mark,
          now,
          staleMarkAllowed,
          limitsForOrder(draft.size, draft.reduceOnly),
        )
      : null;
  // The names a field message uses: the balance names this ticket shows, not the market list's.
  const fieldMarket = market
    ? { ...market, base: baseName, quote: quoteUnit || market.quote }
    : undefined;

  const leftAvailable =
    funds && (!funds.shortfall || coveringTopUp) && !isSpotSell
      ? fromFixedPoint(
          toFixedPoint(backingAvailable) + (coveringTopUp?.amount ?? 0n) - funds.requiredQuote,
          2,
        )
      : null;

  const priceNumber = Number(priceText);
  const restsPassively =
    canRest &&
    Number.isFinite(markNumber) &&
    Number.isFinite(priceNumber) &&
    (side === "buy" ? priceNumber < markNumber : priceNumber > markNumber);

  const unroundedFee = estimate ? fromFixedPoint(estimate.fee, 9) : "0";
  const summaryRows: SummaryRow[] | null = estimateDisplay
    ? [
        {
          label: "Position size",
          value: `${formatDecimal(quantityText, sizeDecimals)} ${baseName} · ${money(estimateDisplay.notional)}`,
        },
        ...(isPerp
          ? [
              {
                label: "Margin held",
                value: money(
                  funds ? fromFixedPoint(funds.marginQuote, 2) : estimateDisplay.initialMargin,
                ),
              },
            ]
          : []),
        ...(coveringTopUp
          ? [{ label: MARGIN_TOP_UP_LABEL, value: money(fromFixedPoint(coveringTopUp.amount, 2)) }]
          : []),
        {
          label: "Fee",
          value: restsPassively ? "None while it rests" : formatFee(unroundedFee, quoteUnit),
        },
        ...(orderType === "market" && priceText
          ? [
              {
                label: side === "buy" ? "Fills up to" : "Fills down to",
                value: `${formatDecimal(priceText, shownDecimals)} ${quoteUnit}`.trim(),
              },
            ]
          : []),
        ...(leftAvailable !== null
          ? [{ label: backingLeftLabel(backing), value: money(leftAvailable) }]
          : []),
      ]
    : null;

  const noOtherPosition = !position || Number(position.size) === 0;
  const liquidationBacking: LiquidationBacking = ownMarginBacks
    ? { kind: "ownMargin", cash: cashAfterMove(flatCash, coveringTopUp?.amount ?? 0n) }
    : {
        kind: "account",
        collateral: collateral ? collateral.total : availableQuote,
        otherCrossPositions: otherCrossPositions || exposureUnreadable,
      };
  const held = heldPosition(position);
  const liquidation =
    isPerp && (noOtherPosition || held) && !reduceOnly && !backing.unknown && quantityText.trim()
      ? estimateTicketLiquidation({
          backing: liquidationBacking,
          held,
          side,
          quantity: quantityText,
          entryPrice: referencePrice,
          priceDecimals: shownDecimals,
          takerFeeBps: limits?.takerFeeBps,
          maintenanceBps: limits?.mmBps,
        })
      : null;

  const exitsOffered = !!market && isPerp && !!applyExits && !reduceOnly && noOtherPosition;
  const exitListMode = allowsExitList(exitCapability);
  const exitsEntry = referencePrice.trim() ? referencePrice : null;
  const exitsCollateral = backing.unknown ? null : liquidationCollateral(liquidationBacking);
  const exitsView =
    market && exitsOffered && !exitListMode
      ? ticketExitsView({
          long: side === "buy",
          entry: exitsEntry,
          size: quantityText,
          tick: market.tickSize,
          priceDecimals,
          takerFeeBps: limits?.takerFeeBps,
          liquidation: liquidation?.kind === "price" ? liquidation.price : null,
          collateral: exitsCollateral,
          lot: market.lotSize,
          limits,
          inputs: exitInputs,
          protect: protectMe,
        })
      : null;
  const exitListView =
    market && exitsOffered && exitListMode
      ? ticketExitListView({
          rows: exitRows,
          long: side === "buy",
          entry: exitsEntry,
          size: quantityText,
          tick: market.tickSize,
          lot: market.lotSize,
          priceDecimals,
          takerFeeBps: limits?.takerFeeBps,
          capability: exitCapability,
        })
      : null;
  const exitListMaxLoss = (() => {
    if (!exitListView || !market) return null;
    if (exitListView.maxLoss) return exitListView.maxLoss;
    const room =
      exitsEntry === null
        ? null
        : liquidationRoomLoss({
            long: side === "buy",
            entry: exitsEntry,
            size: quantityText,
            collateral: exitsCollateral,
            lot: market.lotSize,
            limits,
          });
    return room === null ? null : { basis: "liquidation" as const, amount: room };
  })();
  const exitError = (exitsView?.hasError ?? false) || (exitListView?.hasError ?? false);

  const shortfall = coveringTopUp ? null : (funds?.shortfall ?? null);
  const unaffordable = shortfall !== null;

  const amountEntered = amountText.trim() !== "";
  const amountValue = parseAmount(amountText);
  const amountInvalid = quantityOverride === null && amountEntered && amountValue === null;
  // A perp order's own funds check is the venue's account-wide one, so once it
  // passes the amount cannot also be held to the free balance (a close needs none).
  const perpFundsCovered = isPerp && funds !== null && shortfall === null;
  const amountOverAvailable =
    quantityOverride === null &&
    amountValue !== null &&
    !perpFundsCovered &&
    amountValue >
      (isSpotSell ? fixedPointOrZero(maxAmountText) : fixedPointOrZero(sizingAvailable));
  const amountTooSmall =
    quantityOverride === null && amountValue !== null && derivedQuantity === "";
  const minimumSizeText =
    limits && fixedPointOrZero(limits.minSize) > fixedPointOrZero(market?.lotSize ?? "0")
      ? limits.minSize.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "")
      : (market?.lotSize ?? "");

  const openSize = Number(position?.size ?? 0);
  const closesOpenPosition =
    isPerp && ((side === "sell" && openSize > 0) || (side === "buy" && openSize < 0));
  const limitsBlock = limitsGate(mainnet, limits, limitsState);
  const sessionState = market ? session.session(market.id) : null;
  const sessionVerdict = sessionDecision({
    state: sessionState,
    side,
    size: quantityText,
    reduceOnly: isPerp && reduceOnly,
    position: isPerp && position ? position.size : null,
    now,
  });
  const sessionBlock = sessionVerdict.kind === "allowed" ? null : sessionVerdict.reason;
  const sessionRule = sessionVerdict.kind === "allowed" ? null : sessionVerdict.rule;
  const sessionNotice = sessionNoticeText(sessionState, now);
  const holdsOpenPosition = isPerp && openSize !== 0;
  const marketBlock = market
    ? marketOrdersBlock({
        viewOnly,
        session: listedSessionUnder(sessionAt(market, now), sessionState),
        now,
        holdsPosition: isPerp && openSize !== 0,
      })
    : null;
  const closesSoon = market && !marketBlock ? closesSoonAt(market, now) : null;
  const fundingState = compact && market && isPerp ? margin.funding(market.id) : null;
  const phoneFunding = fundingState ? ticketFundingText(fundingState, now) : null;
  const earningsNote =
    market && !marketBlock && isPerp && !reduceOnly && !closesOpenPosition
      ? earningsAhead({
          market,
          earnings: earningsFor(EARNINGS, market.id),
          move: { kind: "unknown" },
          now,
        })
      : null;
  const availableBlocks = unknownCollateralBlocks({
    availableUnknown: backing.unknown,
    isPerp,
    reduceOnly,
    reduceOnlyGrows: funds?.reduceOnlyGrows,
  });
  const [sizePriceDetailsOpen, setSizePriceDetailsOpen] = useState(false);
  const sizePrice = marketBlock
    ? null
    : ticketSizePrice({
        curve: priceCurve,
        side,
        orderType,
        quantity: ticketQuantity,
        limitPrice: ticketLimitPrice,
        markPrice: freshMarkPrice(mark, now),
        priceDecimals: shownDecimals,
        quoteDecimals: QUOTE_DISPLAY_DECIMALS,
        makersPerOrder: makersPerOrder(nextLayout),
      });
  const fillable =
    sizePrice && market ? fillableSize(sizePrice, fixedPointOrZero(market.lotSize)) : null;
  const accountUnknown = hasWallet && (!!accountError || !accountLoaded);
  const ownMarginFunded = ownMarginBacks && fixedPointOrZero(backingAvailable) > 0n;
  const noFunds =
    hasWallet &&
    !accountUnknown &&
    !availableUnknown &&
    Number(availableQuote) <= 0 &&
    !(isSpotSell && Number(availableBase) > 0) &&
    !ownMarginFunded &&
    !closesOpenPosition;
  const depositOffered = noFunds && !testCopy && onRequestDeposit !== null;

  // Spot buy, this browser's spot quote balance is empty, but there is
  // collateral to move: the primary action becomes "Move funds to spot"
  // rather than a pointless test-funds grant (one grant only, already
  // spent) or a submit that would just fail for insufficient balance. See
  // `needsSpotTransfer` in trading/spotTransfer.ts for the decision itself.
  const needsTransfer = needsSpotTransfer({
    isPerp,
    side,
    hasWallet,
    canTransfer: !!onTransferToSpot,
    spotAvailable: Number(quoteBalance?.available ?? "0"),
    collateralAvailable:
      collateral && !isAvailableUnknown(collateral, now)
        ? Number(transferableAmount(collateral))
        : null,
  });
  const suggestedTransferAmount = funds ? fromFixedPoint(funds.requiredQuote, 6) : undefined;

  const canSubmit =
    hasWallet &&
    !upgradePaused &&
    !marketBlock &&
    !sessionBlock &&
    !gate &&
    !accountUnknown &&
    !availableBlocks &&
    !limitsBlock &&
    !pausedBlock &&
    !noFunds &&
    !!market &&
    !!validation?.valid &&
    !amountOverAvailable &&
    !unaffordable &&
    !exitError &&
    !staleBlock &&
    !closingOnlyBlock &&
    !submitting &&
    !placeOrderPending &&
    !unknownHold;

  const confirmBlocker = (() => {
    if (!market) return null;
    if (upgradePaused) return MOVING_PAUSED;
    if (marketBlock) return marketBlock;
    if (sessionBlock) return sessionBlock;
    if (gate) return tradeGateLabel(gate);
    if (unknownHold) return "An earlier order may have reached the venue. Check it first.";
    if (accountUnknown) return "Your account could not be read, so this order cannot be placed.";
    if (limitsBlock) return limitsGateText(limitsBlock);
    if (pausedBlock) return pausedReason;
    if (availableBlocks) {
      if (ownMarginBacks) return backingUnknownText;
      return exposureUnreadable
        ? UNREADABLE_EXPOSURE_ORDERS_NOTICE
        : "Available collateral is unavailable until the price updates.";
    }
    if (validation?.errors.quantity) {
      return describeFieldError(validation.errors.quantity, fieldMarket ?? market, limits);
    }
    if (validation?.errors.price) {
      return describeFieldError(validation.errors.price, fieldMarket ?? market, limits);
    }
    if (exitError) return EXIT_ERROR_REASON;
    if (staleBlock) return "Market data is too old. Wait for a fresh mark.";
    if (closingOnlyBlock) return CLOSING_ONLY_NOTICE;
    if (amountOverAvailable) return backingConfirmText(backing.source, "over", !!withAccount);
    if (unaffordable) return backingConfirmText(backing.source, "short", !!withAccount);
    if (placeOrderPending) return "An order is still being checked with the venue.";
    return canSubmit ? null : "This order cannot be placed right now.";
  })();

  /** The one line that says why the order button is off, only while the form itself is what is missing. */
  const reason: { text: string; tone: ReasonTone; code: OrderBlockReason | null } | null = (() => {
    if (!market || !validation) return null;
    if (upgradePaused && hasWallet) return { text: MOVING_PAUSED, tone: "warning", code: null };
    if (marketBlock || !hasWallet || gate || accountUnknown) return null;
    if (sessionRule) return { text: sessionRule, tone: "warning", code: null };
    if (limitsBlock) {
      return {
        text: limitsGateText(limitsBlock),
        tone: limitsBlock === "failed" ? "error" : "neutral",
        code: limitsBlock === "failed" ? "limits_failed" : "limits_loading",
      };
    }
    if (pausedBlock) return { text: pausedReason, tone: "warning", code: "paused" };
    if (availableBlocks) {
      if (ownMarginBacks) return { text: backingUnknownText, tone: "warning", code: null };
      return exposureUnreadable
        ? { text: UNREADABLE_EXPOSURE_ORDERS_NOTICE, tone: "warning", code: "exposure_unreadable" }
        : null;
    }
    if (unknownHold || placeOrderPending || needsTransfer) return null;
    if (noFunds) {
      if (!testCopy) {
        return {
          text: depositOffered
            ? `Add ${quoteUnit || "USDC"} to place an order`
            : `Deposit ${quoteUnit || "funds"} to trade`,
          tone: "neutral",
          code: "no_funds",
        };
      }
      return grantAlreadyUsed
        ? { text: "No funds left to trade with", tone: "neutral", code: "no_funds" }
        : null;
    }
    if (staleBlock) {
      return {
        text: `The price is ${markAge !== null ? formatRelativeAge(markAge) : "too"} old. Waiting for a fresh one.`,
        tone: "warning",
        code: "stale_price",
      };
    }
    if (closingOnlyBlock)
      return { text: CLOSING_ONLY_NOTICE, tone: "warning", code: "closing_only" };
    if (orderType === "market" && !priceText) {
      return { text: "Waiting for the current price", tone: "neutral", code: "waiting_for_price" };
    }
    if (quantityOverride !== null) {
      if (validation.errors.quantity) {
        return {
          text: describeFieldError(validation.errors.quantity, fieldMarket ?? market, limits),
          tone: "error",
          code: "invalid_quantity",
        };
      }
    } else if (!amountEntered) {
      return { text: "Enter an amount", tone: "neutral", code: null };
    } else if (amountInvalid) {
      return { text: "Enter an amount like 25.00", tone: "error", code: "invalid_amount" };
    } else if (amountOverAvailable) {
      return {
        text: isSpotSell
          ? `You hold ${formatDecimal(availableBase, sizeDecimals)} ${baseName}`
          : backingOverAmountText(backing, money, withAccount),
        tone: "error",
        code: "over_available",
      };
    } else if (amountTooSmall) {
      return {
        text: `Too small to trade. The minimum is ${minimumSizeText} ${baseName}`,
        tone: "error",
        code: "too_small",
      };
    } else if (validation.errors.quantity) {
      return {
        text: describeFieldError(validation.errors.quantity, fieldMarket ?? market, limits),
        tone: "error",
        code: "invalid_quantity",
      };
    }
    if (validation.errors.price) {
      return {
        text: describeFieldError(validation.errors.price, fieldMarket ?? market, limits),
        tone: "error",
        code: "invalid_price",
      };
    }
    if (exitError) return { text: EXIT_ERROR_REASON, tone: "error", code: null };
    if (shortfall) {
      return {
        text:
          shortfall.asset === "base"
            ? `You hold ${formatDecimal(shortfall.available, sizeDecimals)} ${baseName}; this sells ${formatDecimal(shortfall.needed, sizeDecimals)}`
            : backingShortfallText({
                needed: shortfall.needed,
                available: withAccount ?? shortfall.available,
                source: backing.source,
                withAccount: withAccount !== null,
                money,
              }),
        tone: "error",
        code: "short_of_funds",
      };
    }
    if (staleMarkAllowed) {
      return {
        text: staleReduceOnlyNotice(
          markAge !== null ? formatRelativeAge(markAge) : null,
          nextLayout,
        ),
        tone: "warning",
        code: "stale_price",
      };
    }
    return null;
  })();

  const blockedCode = canSubmit ? null : (reason?.code ?? null);
  useEffect(() => {
    if (!blockedCode) return;
    const timer = setTimeout(
      () => trackOnce(`order_blocked:${blockedCode}`, "order_blocked", { reason: blockedCode }),
      BLOCK_SETTLED_MS,
    );
    return () => clearTimeout(timer);
  }, [blockedCode]);
  const ticketShown = market !== null && market !== undefined;
  useEffect(() => {
    if (ticketShown) trackOnce("ticket_seen", "ticket_seen");
  }, [ticketShown]);

  /** What the dialog will freeze: the exact signed fields and the worst case the order can cost. */
  function freezeOrder(): FrozenOrder | null {
    if (!draft || !market || !mark) return null;
    const worstCost = isSpotSell
      ? `${formatDecimal(quantityText, sizeDecimals)} ${baseName} sold`
      : funds
        ? `${money(fromFixedPoint(funds.requiredQuote, 6))} including fee${isPerp ? " and margin" : ""}`
        : UNAVAILABLE;
    return {
      draft: { ...draft },
      descriptor: {
        market: market.id,
        side,
        type: orderType,
        price: priceText,
        size: quantityText,
        kind: market.kind,
        baseUnit,
        quoteUnit,
        priceDecimals: shownDecimals,
        sizeDecimals,
      },
      markPrice: mark.price,
      worstCost,
      leverage: effectiveLeverage,
      priceTyped: priceOverride !== null,
      summaryRows: summaryRows ? [...summaryRows, ...exitSummaryRows()] : summaryRows,
      marginTopUp: coveringTopUp
        ? { amount: coveringTopUp.amount, note: marginTopUpNote(coveringTopUp.amount, money) }
        : null,
    };
  }

  function exitSummaryRows(): SummaryRow[] {
    if (!exitsView) return [];
    return (["takeProfit", "stopLoss"] as const).flatMap((kind) => {
      const price = exitsView.prices[kind];
      return price
        ? [
            {
              label: TRIGGER_NAME[kind],
              value: `${formatDecimal(price, shownDecimals)} ${quoteUnit}`.trim(),
            },
          ]
        : [];
    });
  }

  function exitsToSet(): Record<TriggerKind, string | null> | null {
    if (!exitsView) return null;
    return exitsView.prices.takeProfit || exitsView.prices.stopLoss ? exitsView.prices : null;
  }

  function changeExit(kind: TriggerKind, source: "price" | "percent", text: string) {
    const next = editExitInput({ inputs: exitInputs, protect: protectMe }, kind, source, text);
    setExitInputs(next.inputs);
    setProtectMe(next.protect);
  }

  function newExitRowId(): string {
    nextExitRowId.current += 1;
    return `exit-row-${nextExitRowId.current}`;
  }

  function changeExitRow(id: string, change: Partial<Pick<ExitRow, "input" | "size">>) {
    setExitRows((rows) => rows.map((row) => (row.id === id ? { ...row, ...change } : row)));
  }

  function spreadTakeProfits(from: string, to: string, steps: number): boolean {
    if (!market) return false;
    const kept = exitRows.filter((row) => row.kind !== "takeProfit");
    if (steps > ladderRoom(kept, exitCapability)) return false;
    const ladder = ladderRows({
      from,
      to,
      steps,
      size: quantityText,
      lot: market.lotSize,
      long: side === "buy",
      tick: market.tickSize,
      priceDecimals,
      idFor: newExitRowId,
    });
    if (!ladder) return false;
    setExitRows([...ladder, ...kept]);
    return true;
  }

  /** Says how the exits came out in the ticket and, through the terminal's own notice, wherever the trader is by then. */
  function reportExits(marketId: string, notice: ExitsNotice) {
    setExitNotes(notice.failure ? [...notice.lines, notice.failure] : notice.lines);
    announceExits?.(marketId, notice.lines, notice.failure);
  }

  /** Sets the exits on the position the order opened, once the order's outcome is certain; says why when it sets none. */
  async function placeExits(
    outcome: PlacedOrderOutcome["result"] | "unknown",
    exits: Record<TriggerKind, string | null>,
    submitted: NewOrderInput,
  ) {
    if (!applyExits || !market) return;
    const settled = outcome === "unknown" ? outcome : await settledPlaceResult(outcome);
    const long = submitted.side === "buy";
    const plan = planExitsAfterOrder({
      outcome: settled,
      orderSize: submitted.size,
      long,
      exits,
      tick: market.tickSize,
      priceDecimals,
    });
    let applied: { done: string[]; failure: string | null } | null = null;
    if (plan.requests.length > 0) {
      const steps: TriggerStep[] = plan.requests.map((request) => ({
        op: "set",
        request,
        remember: {
          price: request.price,
          size: request.size,
          slippageBps: DEFAULT_TRIGGER_SLIPPAGE_BPS,
          long,
        },
      }));
      try {
        applied = await applyExits(market.id, steps);
      } catch (error) {
        applied = { done: [], failure: userMessageLine(error, { nothingSent: true }) };
      }
      setExitInputs(NO_EXIT_INPUTS);
    }
    reportExits(market.id, exitsNotice(plan, applied));
  }

  /** The one entry to the confirmation, from a click and from a dock Close: nothing opens unless the order can be placed right now. */
  function openConfirm() {
    if (!canSubmit) {
      setSubmitError(confirmBlocker);
      return;
    }
    if (mainnet && needsAcknowledgement(browserLocalStorage(), ownerAddress, ackedBy)) {
      setShowAck(true);
      return;
    }
    const order = freezeOrder();
    if (!order) return;
    // The price stops following the mark while it is under review.
    setPriceOverride(order.draft.price);
    setFrozen(order);
    setFrozenExits(exitsToSet());
    setFrozenCarried(exitListView?.sendable.length ? exitListView.sendable : null);
    setExitNotes([]);
    setSubmitError(null);
    setShowConfirm(true);
  }

  // Opens the confirmation for a dock Close only once the prefilled values
  // are in the render, through the same checks as a click on the primary
  // button.
  useEffect(() => {
    if (!openAfterPrefill) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOpenAfterPrefill(false);
    openConfirm();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openAfterPrefill]);

  // The review stands only while the order is what was shown and the mark is
  // where it was; otherwise it must be reopened.
  const reviewInvalid = (() => {
    if (!showConfirm || !frozen || !draft) return null;
    const changed =
      draft.market !== frozen.draft.market ||
      draft.side !== frozen.draft.side ||
      draft.type !== frozen.draft.type ||
      draft.price !== frozen.draft.price ||
      draft.size !== frozen.draft.size ||
      draft.reduceOnly !== frozen.draft.reduceOnly ||
      draft.goodFor !== frozen.draft.goodFor;
    if (changed) return "The order was changed after you opened this review.";
    if (markMovedMaterially(frozen.markPrice, mark?.price)) {
      return "The market price moved after you opened this review.";
    }
    return frozenMoveProblem(frozen);
  })();

  /** Why the move a review froze no longer stands with the figures as they are now, or null. */
  function frozenMoveProblem(order: FrozenOrder): string | null {
    return reviewedMoveProblem({
      reviewed: order.marginTopUp?.amount ?? null,
      needed: topUp,
      room: topUpRoom,
      ownFree: backingAvailable,
      requiredQuote: funds?.requiredQuote ?? null,
    });
  }

  // A close's worst price sits at the edge of the crossing band around the
  // mark it was built from. It is never changed under the owner: the reviewed
  // price is the one that is sent. If the mark has moved so that price is now
  // outside the band, nothing is sent and the review opens again with the
  // price built from the mark as it is now.
  const boundLeftBand =
    showConfirm &&
    frozen !== null &&
    limits !== undefined &&
    mark !== null &&
    frozen.draft.type === "market" &&
    frozen.draft.reduceOnly === true &&
    priceOutsideBand(frozen.draft.side, frozen.draft.price, mark.price, limits.bandBps);
  useEffect(() => {
    if (!boundLeftBand) return;
    /* eslint-disable react-hooks/set-state-in-effect */
    setShowConfirm(false);
    setPriceOverride(null);
    setBoundNote(BOUND_MOVED_NOTE);
    setOpenAfterPrefill(true);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [boundLeftBand]);

  // The market limits were dropped (a new session is being read): a review
  // built on the old ones no longer stands, so it closes at once.
  const reviewLostLimits = showConfirm && limitsBlock !== null;
  useEffect(() => {
    if (!reviewLostLimits) return;
    /* eslint-disable react-hooks/set-state-in-effect */
    setShowConfirm(false);
    setBoundNote(null);
    if (frozen && !frozen.priceTyped) setPriceOverride(null);
    setSubmitError("The market settings changed. Review the order again once they load.");
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [reviewLostLimits, frozen]);

  /** Says what came of the exits the order itself carried, once the order's outcome is certain. */
  async function reportCarriedExits(
    outcome: PlacedOrderOutcome["result"],
    carried: SendableExit[],
    marketId: string,
  ) {
    const settled = await settledPlaceResult(outcome);
    reportExits(marketId, exitListNotice(carriedExitReports(carried, settled)));
    if (settled.status !== "rejected") setExitRows([]);
  }

  async function runSubmit(
    order: FrozenOrder,
    exits: Record<TriggerKind, string | null> | null,
    carried: SendableExit[] | null,
  ) {
    if (!market || submittingRef.current) return;
    // The full check again, on the frozen order and the mark as it is now.
    const recheck = validateOrder(
      order.draft,
      marketForOrder(market, order.draft.size, order.draft.reduceOnly),
      mark,
      now,
      staleMarkAllowed,
      limitsForOrder(order.draft.size, order.draft.reduceOnly),
    );
    const marginExpired = unknownCollateralBlocks({
      availableUnknown: ownMarginBacks
        ? backing.unknown
        : isPerp && isAvailableUnknown(collateral, clockNow(now)),
      isPerp,
      reduceOnly: order.draft.reduceOnly === true,
      reduceOnlyGrows: funds?.reduceOnlyGrows,
    });
    const moveProblem = frozenMoveProblem(order);
    if (
      !canSubmit ||
      marginExpired ||
      !recheck.valid ||
      markMovedMaterially(order.markPrice, mark?.price) ||
      moveProblem
    ) {
      track("order_blocked", { reason: "changed_since_review" });
      setSubmitError(
        confirmBlocker ?? moveProblem ?? "The order can no longer be placed as reviewed.",
      );
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError(null);
    setRestToSend(null);
    setMarginNote(null);
    const { draft: submitted, descriptor, marginTopUp: move } = order;
    const marginLeft = (outcome: Parameters<typeof marginLeftNote>[0]["outcome"]) =>
      move &&
      setMarginNote(
        marginLeftNote({ amount: move.amount, outcome, holdsPosition: holdsOpenPosition, money }),
      );
    try {
      track("order_submitted", { type: submitted.type });
      const sent = await placeWithMarginFirst({
        move: move && { market: market.id, amount: move.amount },
        addMargin: (marketId, amount) => margin.addMargin(marketId, amount),
        place: () =>
          placeOrder(
            carried
              ? { ...submitted, exits: carried.map((exit) => ({ ...exit, worstPrice: null })) }
              : submitted,
          ),
      });
      if (sent.kind === "notMoved") {
        setSubmitError(marginMoveFailedText(sent.reason));
        return;
      }
      const outcome = sent.value;
      track("order_result", { result: outcome.result.status });
      if (move) {
        void settledPlaceResult(outcome.result).then((settled) =>
          marginLeft(moveOutcomeOf(settled)),
        );
      }
      onOrderPlaced(outcome, descriptor);
      void settledPlaceResult(outcome.result).then((settled) => {
        const ended = fillLimitRest(settled);
        setRestToSend(ended && { ended, prefill: restPrefill(submitted, ended.rest) });
      });
      if (outcome.result.status !== "rejected") {
        setAmountText("");
        setQuantityOverride(null);
        setPriceOverride(null);
      }
      if (exits) await placeExits(outcome.result, exits, submitted);
      if (carried) await reportCarriedExits(outcome.result, carried, market.id);
      // The panel must always start at its top, or the side and type buttons
      // can end up scrolled out of view: a fill grows the summary above the
      // button, which can leave the scroll position mid-panel on the next
      // render.
      containerRef.current?.parentElement?.scrollTo({ top: 0 });
    } catch (error) {
      track("order_result", { result: "error", reason: failureReasonOf(error) });
      if (error instanceof OrderOutcomeUnknownError) {
        onOrderUnknown(descriptor, error.hold);
        if (exits) reportExits(market.id, { lines: [], failure: UNKNOWN_OUTCOME_NOTE });
        marginLeft("unknown");
      } else {
        setSubmitError(userMessageLine(error, { nothingSent: !move }));
        marginLeft("notSent");
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  function fillInRest(prefill: RestPrefill) {
    setOrderType(prefill.type);
    setSide(prefill.side);
    setQuantityOverride(prefill.size);
    setAmountText("");
    setPriceOverride(prefill.price);
    setReduceOnly(prefill.reduceOnly);
    setRestToSend(null);
  }

  function focusFirstInvalid() {
    if (!quantityText || validation?.errors.quantity) amountInputRef.current?.focus();
    else if (validation?.errors.price) priceInputRef.current?.focus();
  }

  function handlePrimaryClick() {
    if (!walletReady || accountUnknown) return;
    if (!hasWallet) {
      if (!walletLocked && !walletlessAction(mainnet).disabled) onCreateWallet();
      return;
    }
    if (needsTransfer) {
      setShowTransfer(true);
      return;
    }
    if (depositOffered) {
      onRequestDeposit?.();
      return;
    }
    if (noFunds && !grantAlreadyUsed && !noFaucet && offersTestFunds(mainnet)) {
      setFunding(true);
      setFundMessage(null);
      onFund()
        .then((outcome) => {
          if (outcome.kind === "alreadyFunded" || outcome.kind === "noFaucet") {
            // Learned only now that this wallet was granted elsewhere, or
            // that this deployment grants nothing: `grantAlreadyUsed` or
            // `noFaucet` flips on the next render and says so in place of
            // the grant action - no separate notice here.
            setFundMessage(null);
          } else if (outcome.kind === "rateLimited") {
            setFundMessage(
              outcome.message ??
                "Too many funding requests from this network right now. Try again shortly.",
            );
          } else if (outcome.kind === "error") {
            setFundMessage(outcome.message);
          } else {
            setFundMessage(null);
            setConfirmingFund(true);
            if (confirmingFundTimeoutRef.current) clearTimeout(confirmingFundTimeoutRef.current);
            confirmingFundTimeoutRef.current = setTimeout(() => setConfirmingFund(false), 15_000);
          }
        })
        .catch((error: unknown) => setFundMessage(userMessageLine(error, { nothingSent: true })))
        .finally(() => setFunding(false));
      return;
    }
    if (!canSubmit) {
      focusFirstInvalid();
      return;
    }
    openConfirm();
  }

  function closeReview() {
    setShowConfirm(false);
    setBoundNote(null);
    if (frozen && !frozen.priceTyped) setPriceOverride(null);
  }

  function handleConfirm() {
    if (!frozen || reviewInvalid || !canSubmit) return;
    closeReview();
    void runSubmit(frozen, frozenExits, frozenCarried);
  }

  function toggleReduceOnly(checked: boolean) {
    setReduceOnly(checked);
    if (!checked) {
      setQuantityOverride(null);
      return;
    }
    const open = Number(position?.size ?? 0);
    const closes = (side === "buy" && open < 0) || (side === "sell" && open > 0);
    setQuantityOverride(closes && position ? withoutSign(position.size) : "");
  }

  function closePositionNow() {
    if (!position) return;
    const request = reduceOnlyPrefill(position, false, 0);
    setOrderType("market");
    setSide(request.side);
    setQuantityOverride(request.size);
    setAmountText("");
    setPriceOverride(null);
    setReduceOnly(true);
  }

  if (!market) {
    return (
      <div
        className={`text-faint p-4 text-[13px] ${compact ? "bg-surface border-line-subtle rounded-panel border" : ""}`}
      >
        Loading market settings.
      </div>
    );
  }

  if (sessionState?.windDownPrice !== undefined) {
    return (
      <div
        className={`p-3 ${compact ? "bg-surface border-line-subtle rounded-panel border" : "min-h-full"}`}
      >
        <p role="status" className="text-warning bg-surface-raised rounded-tile p-2 text-[12px]">
          {windDownText(sessionState.windDownPrice)}
        </p>
      </div>
    );
  }

  const word = sideWord(isPerp, side);
  const submitLabel = testCopy ? placeLabel(word.toLowerCase(), mainnet) : `${word} ${baseName}`;

  let primaryLabel = submitLabel;
  let primaryClass = side === "buy" ? btnSafe : btnDanger;
  let primaryDisabled = !canSubmit;
  if (!walletReady) {
    primaryLabel = "Loading wallet…";
    primaryClass = btnPrimary;
    primaryDisabled = true;
  } else if (!hasWallet && walletLocked) {
    primaryLabel = "Unlock your wallet to trade";
    primaryClass = btnGhost;
    primaryDisabled = true;
  } else if (!hasWallet) {
    const action = walletlessAction(mainnet);
    primaryLabel = action.label;
    primaryClass = action.disabled ? btnGhost : btnPrimary;
    primaryDisabled = action.disabled;
  } else if (upgradePaused) {
    primaryClass = btnGhost;
    primaryDisabled = true;
  } else if (marketBlock) {
    primaryLabel = viewOnly ? "View only" : "Market closed";
    primaryClass = btnGhost;
    primaryDisabled = true;
  } else if (sessionBlock) {
    primaryLabel = "Market closed";
    primaryClass = btnGhost;
    primaryDisabled = true;
  } else if (gate) {
    primaryLabel = tradeGateLabel(gate);
    primaryClass = btnGhost;
    primaryDisabled = true;
  } else if (accountUnknown) {
    primaryLabel = accountError ? "Account unavailable" : "Loading account…";
    primaryClass = btnGhost;
    primaryDisabled = true;
  } else if (limitsBlock) {
    primaryLabel =
      limitsBlock === "failed" ? "Market settings unavailable" : "Loading market settings…";
    primaryClass = btnGhost;
    primaryDisabled = true;
  } else if (availableBlocks) {
    primaryLabel = exposureUnreadable ? "Orders paused" : "Waiting for price";
    primaryClass = btnGhost;
    primaryDisabled = true;
  } else if (unknownHold) {
    primaryLabel = "Order outcome unknown";
    primaryClass = btnGhost;
    primaryDisabled = true;
  } else if (placeOrderPending) {
    primaryLabel = "Checking with the venue…";
    primaryClass = btnGhost;
    primaryDisabled = true;
  } else if (needsTransfer) {
    primaryLabel = "Move funds to spot";
    primaryClass = btnPrimary;
    primaryDisabled = false;
  } else if (noFunds && confirmingFund && collateral !== undefined) {
    primaryLabel = "Confirming on chain…";
    primaryClass = btnGhost;
    primaryDisabled = true;
  } else if (depositOffered) {
    primaryLabel = "Deposit USDC";
    primaryClass = btnPrimary;
    primaryDisabled = false;
  } else if (noFunds && (grantAlreadyUsed || !testCopy)) {
    // Nowhere left to ask for funds: the reason line under the button says
    // so, and the action stays the ordinary, disabled order button.
    primaryClass = btnGhost;
    primaryDisabled = true;
  } else if (noFunds && testCopy && noFaucet) {
    primaryLabel = testCopy.noFaucetLabel;
    primaryClass = btnGhost;
    primaryDisabled = true;
  } else if (noFunds && testCopy) {
    // The size of a grant, and whether one exists at all, is the service's
    // to say: it is only known once asked, so the offer names no amount.
    primaryLabel = testCopy.getFundsLabel;
    primaryClass = btnPrimary;
    primaryDisabled = funding;
  } else if (!canSubmit) {
    primaryClass = btnGhost;
  }

  const fundsMissing = noFunds || backing.unknown || accountUnknown || !hasWallet;
  const percentDisabled = fundsMissing || fixedPointOrZero(maxAmountText) <= 0n;
  const availableText = isSpotSell
    ? `Available ${formatDecimal(availableBase, sizeDecimals)} ${baseName}`
    : ownMarginBacks
      ? backingAvailableText(backing, money)
      : availableUnknown && collateral
        ? availableLabel(collateral, money, now)
        : confirmingFund && collateral !== undefined && Number(availableQuote) <= 0
          ? "Confirming on chain…"
          : grantAlreadyUsed
            ? `Grant used · ${money(availableQuote)} available`
            : `Available ${money(availableQuote)}`;

  return (
    <div
      ref={containerRef}
      className={`flex flex-col gap-3 p-3 ${
        compact ? "bg-surface border-line-subtle rounded-panel border" : "min-h-full"
      }`}
    >
      {setup}

      <div className="flex items-center justify-between gap-2">
        <p className="text-ink-strong text-[14px] font-medium">
          {isPerp ? `${baseName} Perpetual` : marketDisplayName(market.id)}
        </p>
        <select
          aria-label="Order type"
          className="text-dim hover:text-ink focus-visible:outline-line-strong cursor-pointer rounded-sm bg-transparent py-1 text-[12px] max-[899px]:min-h-11 max-[899px]:px-2"
          value={orderType}
          onChange={(event) => setOrderType(event.target.value as "market" | "limit")}
        >
          <option value="market" disabled={tradingPaused && !closing}>
            Market
          </option>
          <option value="limit">Limit</option>
        </select>
      </div>

      {sessionNotice !== null && (
        <div
          role="status"
          className="text-warning bg-surface-raised rounded-tile flex flex-col gap-2 p-2 text-[12px]"
        >
          <p>{sessionNotice}</p>
          {sessionState?.state === "closed" && holdsOpenPosition && (
            <button
              type="button"
              className={`${btnGhost} min-h-11 w-full text-[13px]`}
              onClick={closePositionNow}
            >
              Close position
            </button>
          )}
        </div>
      )}

      {phoneFunding && <p className="text-faint tnum text-[11px]">{phoneFunding}</p>}

      {isPerp && (
        <MarginModeControl
          market={market.id}
          state={margin.marketMargin(market.id)}
          adapter={margin}
        />
      )}

      {marketBlock && (
        <p
          role="status"
          className={`${viewOnly ? "text-dim" : "text-warning"} bg-surface-raised rounded-tile p-2 text-[12px]`}
        >
          {marketBlock}
        </p>
      )}

      {closesSoon !== null && (
        <p role="status" className="text-warning bg-surface-raised rounded-tile p-2 text-[12px]">
          {closingSoonTicketText(closesSoon, now)}
        </p>
      )}

      {earningsNote !== null && (
        <TicketEarningsNote ahead={earningsNote} marketName={market.name} />
      )}

      {tradingPaused && (
        <div role="status" className="text-warning bg-surface-raised rounded-tile p-2 text-[12px]">
          <p>{TRADING_PAUSED_NOTICE}</p>
          {closing && <p className="mt-1">{CLOSING_WHILE_PAUSED_NOTE}</p>}
        </div>
      )}

      <div
        className="bg-surface-raised border-line flex gap-0.5 rounded-full border p-0.5"
        role="group"
        aria-label="Side"
      >
        {(["buy", "sell"] as const).map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={side === value}
            onClick={() => setSide(value)}
            className={`h-9 flex-1 rounded-full text-[13px] font-medium transition-colors max-[899px]:h-11 ${
              side === value
                ? value === "buy"
                  ? "bg-safe text-(--color-base)"
                  : "bg-danger text-(--color-base)"
                : "text-dim hover:text-ink"
            }`}
          >
            {sideWord(isPerp, value)}
          </button>
        ))}
      </div>
      {sentAsIoc && (
        <p className="text-faint -mt-2 text-[11px]">
          This limit order fills now or cancels. Resting orders are not open to every account yet.
        </p>
      )}

      {quantityOverride === null ? (
        <div>
          <div className="flex items-baseline justify-between gap-2">
            <label className="text-faint text-[12px]" htmlFor="order-amount">
              Amount{quoteUnit && ` (${quoteUnit})`}
            </label>
            <span className="text-faint tnum text-[11px]">{availableText}</span>
          </div>
          <div className="relative mt-1.5">
            <input
              ref={amountInputRef}
              id="order-amount"
              className={`${input} tnum h-12 pr-16 text-[20px]`}
              inputMode="decimal"
              autoComplete="off"
              placeholder="0.00"
              value={amountText}
              onChange={(event) => setAmountText(event.target.value)}
            />
            <span className="text-faint pointer-events-none absolute inset-y-0 right-3 flex items-center text-[12px]">
              {quoteUnit}
            </span>
          </div>
          <div className="mt-2 flex gap-1.5" role="group" aria-label="Amount shortcuts">
            {PERCENT_SHORTCUTS.map((pct) => (
              <button
                key={pct}
                type="button"
                disabled={percentDisabled}
                className={`${btnGhost} h-8 min-h-8 flex-1 text-[12px]`}
                onClick={() => setAmountText(amountForPercent(maxAmountText, pct))}
              >
                {pct === 100 ? "Max" : `${pct}%`}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div>
          <div className="flex items-baseline justify-between gap-2">
            <label className="text-faint text-[12px]" htmlFor="order-size">
              Size ({baseName})
            </label>
            <button
              type="button"
              className="text-faint hover:text-ink text-[11px] underline"
              onClick={() => setQuantityOverride(null)}
            >
              Enter an amount instead
            </button>
          </div>
          <input
            ref={amountInputRef}
            id="order-size"
            className={`${input} tnum mt-1.5 h-12 text-[20px]`}
            inputMode="decimal"
            autoComplete="off"
            value={quantityOverride}
            onChange={(event) => setQuantityOverride(event.target.value)}
          />
        </div>
      )}

      {isPerp && quantityOverride === null && (
        <div>
          <div className="flex items-end justify-between">
            <label className="text-faint text-[12px]" htmlFor="order-leverage">
              Leverage
            </label>
            <span className="tnum text-ink-strong text-[26px] leading-none font-medium">
              {leverageLabel(effectiveLeverage)}
            </span>
          </div>
          <input
            id="order-leverage"
            type="range"
            min={1}
            max={market.maxLeverage}
            step={LEVERAGE_STEP}
            value={effectiveLeverage}
            onChange={(event) => setLeverage(Number(event.target.value))}
            className={`${rangeBrand} mt-3`}
          />
          {liquidation && (
            <TicketLiquidationLine
              liquidation={liquidation}
              decimals={shownDecimals}
              quoteUnit={quoteUnit}
              afterOrder={held !== null}
            />
          )}
        </div>
      )}

      {orderType === "limit" && (
        <div>
          <label className="text-faint text-[12px]" htmlFor="order-price">
            Limit price{quoteUnit && ` (${quoteUnit})`}
          </label>
          <input
            ref={priceInputRef}
            id="order-price"
            className={`${input} tnum mt-1.5`}
            inputMode="decimal"
            value={priceText}
            onChange={(event) => setPriceOverride(event.target.value)}
          />
          {slider && (
            <input
              type="range"
              aria-label="Price slider, within 10 percent of the current price"
              min={slider.min}
              max={slider.max}
              step={1}
              value={sliderPosition(priceText, markNumber, tickSize, slider)}
              onChange={(event) =>
                setPriceOverride(priceAtTick(Number(event.target.value), tickSize, priceDecimals))
              }
              className={`${rangeBrand} mt-3`}
            />
          )}
          <p className="text-faint mt-1 text-[11px]">
            {reduceOnlyLimit
              ? "Closes now at this price or better. A reduce-only order never rests, so any part that does not fill is cancelled."
              : "Fills only at this price or better."}
          </p>
        </div>
      )}

      {supportsGoodFor && canRest && (
        <div>
          <label className="text-faint text-[12px]" htmlFor="order-good-for">
            Good for
          </label>
          <select
            id="order-good-for"
            className={`${input} mt-1.5`}
            value={goodFor}
            onChange={(event) => setGoodFor(event.target.value as NewOrderInput["goodFor"])}
          >
            {GOOD_FOR_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
      )}

      {isPerp && position && Number(position.size) !== 0 && (
        <label className="text-dim flex items-center gap-2 text-[12px] max-[899px]:min-h-11">
          <input
            type="checkbox"
            checked={reduceOnly}
            onChange={(event) => toggleReduceOnly(event.target.checked)}
          />
          Reduce only
        </label>
      )}

      {exitsView && (
        <>
          <TicketExits
            open={exitsOpen}
            onToggle={() => setExitsOpen((value) => !value)}
            view={exitsView}
            long={side === "buy"}
            quoteUnit={quoteUnit}
            shownDecimals={shownDecimals}
            protect={protectMe}
            onProtectChange={setProtectMe}
            onChange={changeExit}
            onUseSafeStop={(price) => changeExit("stopLoss", "price", price)}
          />
          {exitsView.maxLoss && <MaxLossLine maxLoss={exitsView.maxLoss} quoteUnit={quoteUnit} />}
        </>
      )}

      {exitListView && (
        <>
          <TicketExitList
            open={exitsOpen}
            onToggle={() => setExitsOpen((value) => !value)}
            rows={exitRows}
            view={exitListView}
            capability={exitCapability}
            quoteUnit={quoteUnit}
            onPrice={(id, source, text) => changeExitRow(id, { input: { source, text } })}
            onSize={(id, size: ExitRowSize) => changeExitRow(id, { size })}
            onRemove={(id) => setExitRows((rows) => rows.filter((row) => row.id !== id))}
            onAdd={(kind) =>
              setExitRows((rows) => addExitRow(rows, kind, exitCapability, newExitRowId()))
            }
            onLadder={spreadTakeProfits}
          />
          {exitListMaxLoss && <MaxLossLine maxLoss={exitListMaxLoss} quoteUnit={quoteUnit} />}
        </>
      )}

      {accountUnknown && accountError && (
        <p role="alert" className="text-danger text-[12px]">
          Could not read your account, so your balance is unknown (not zero). Trading
          {testCopy ? testCopy.accountErrorLead : " is"} off until it loads. Reload the page to try
          again.
        </p>
      )}
      {unknownHold && (
        <div role="alert" className="text-danger text-[12px]">
          <p>
            An order may have reached the venue and its result is unknown. Check Open orders and
            Positions before placing another. The form stays locked until one of its fills shows up
            or you clear this, which is possible only{" "}
            {now >= unknownHold.clearableAtMs
              ? "now."
              : `in about ${Math.ceil((unknownHold.clearableAtMs - now) / 1000)}s.`}
          </p>
          <button
            type="button"
            className={`${btnGhost} mt-1 h-8 px-3 text-[12px]`}
            disabled={now < unknownHold.clearableAtMs}
            onClick={() => {
              if (
                window.confirm(
                  "The order may still be live and may still fill. Clear the lock only if you checked Open orders and Positions and accept that risk. Clear the lock?",
                )
              ) {
                onClearUnknownHold();
              }
            }}
          >
            I checked, clear the lock
          </button>
        </div>
      )}

      <OrderSummary
        rows={summaryRows}
        footer={
          sizePrice &&
          ticketQuantity !== null && (
            <PriceForSizeLine
              result={sizePrice}
              side={side}
              quantity={ticketQuantity}
              baseName={baseName}
              quoteUnit={quoteUnit}
              priceDecimals={shownDecimals}
              sizeDecimals={sizeDecimals}
              detailsOpen={sizePriceDetailsOpen}
              onDetailsOpenChange={setSizePriceDetailsOpen}
              fillableSize={fillable}
              onUseFillable={
                fillable === null
                  ? undefined
                  : () => {
                      setQuantityOverride(fromFixedPoint(fillable, sizeDecimals));
                      setAmountText("");
                    }
              }
            />
          )
        }
      />

      <div className="bg-surface max-[899px]:border-line-subtle max-[899px]:before:from-surface sticky bottom-0 z-10 -mx-3 mt-auto -mb-3 flex flex-col gap-2 px-3 pt-2 pb-3 max-[899px]:border-t max-[899px]:before:pointer-events-none max-[899px]:before:absolute max-[899px]:before:inset-x-0 max-[899px]:before:bottom-full max-[899px]:before:h-6 max-[899px]:before:bg-linear-to-t max-[899px]:before:to-transparent">
        <button
          type="button"
          className={`${primaryClass} h-12 w-full text-[14px]`}
          disabled={primaryDisabled}
          onClick={handlePrimaryClick}
        >
          {funding ? "Requesting…" : submitting ? "Submitting…" : primaryLabel}
        </button>

        {lastOrderStatus}

        {reason && (
          <p
            role={reason.tone === "error" ? "alert" : "status"}
            className={`${REASON_TONE_CLASS[reason.tone]} text-center text-[12px]`}
          >
            {reason.text}
          </p>
        )}

        {coveringTopUp && (
          <p role="status" className="text-dim text-center text-[12px]">
            {marginTopUpNote(coveringTopUp.amount, money)}
          </p>
        )}

        {/* Only a genuine problem (rate limit, error) ever shows here now, and
          only while it is still true: `noFunds` turning false (funds
          landed) retires it instead of leaving it under the button
          alongside a working order form. */}
        {fundMessage && noFunds && (
          <p className="text-warning text-center text-[12px]">{fundMessage}</p>
        )}
        {noFaucet && noFunds && testCopy && (
          <p className="text-dim text-center text-[12px]">{testCopy.noFaucetNotice}</p>
        )}
        {exitNotes.map((note) => (
          <p key={note} role="status" className="text-warning text-center text-[12px]">
            {note}
          </p>
        ))}
        {marginNote && (
          <p role="status" className="text-warning text-center text-[12px]">
            {marginNote}
          </p>
        )}
        {restToSend && (
          <FillLimitNotice
            ended={restToSend.ended}
            baseName={baseName}
            sizeDecimals={sizeDecimals}
            onSendRest={() => fillInRest(restToSend.prefill)}
          />
        )}
        {submitError && (
          <p role="alert" className="text-danger text-center text-[13px]">
            {submitError}
          </p>
        )}
      </div>

      {showTransfer && onTransferToSpot && collateral && (
        <TransferControl
          onTransfer={onTransferToSpot}
          collateral={collateral}
          spot={quoteBalance ?? null}
          quoteSymbol={quoteUnit}
          prefillAmount={suggestedTransferAmount}
          initiallyOpen
          onDone={() => setShowTransfer(false)}
        />
      )}

      {showAck && (
        <RealMoneyDialog
          onBack={() => setShowAck(false)}
          onAccept={() => {
            recordAcknowledgement(browserLocalStorage(), ownerAddress);
            setAckedBy(ownerAddress);
            setShowAck(false);
            setOpenAfterPrefill(true);
          }}
        />
      )}

      {showConfirm && frozen && (
        <ConfirmOrderDialog
          order={frozen}
          isPerp={isPerp}
          makersListed={makersListed}
          sizeDecimals={sizeDecimals}
          priceDecimals={shownDecimals}
          baseName={baseName}
          quoteUnit={quoteUnit}
          reviewInvalid={reviewInvalid}
          note={boundNote}
          blocker={confirmBlocker}
          canSubmit={canSubmit}
          submitLabel={submitLabel}
          onBack={closeReview}
          onConfirm={handleConfirm}
        />
      )}
    </div>
  );
}
