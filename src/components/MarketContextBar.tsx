"use client";

import { useState, type ReactNode } from "react";
import { SHOW_FROM_SPOT_WIDTH, WizardSpot, type WizardSpotData } from "@/components/FunWizard";
import { formatDecimal, formatUpdatedAge } from "@/lib/format";
import { ageMs, isStale, STALE_MARK_MS } from "@/lib/market-data/selectors";
import { shownPriceDecimals, sizeDecimalsOf } from "@/lib/market-data/precision";
import { ASSUMED_TAKER_FEE_BPS } from "@/lib/trading/risk";
import { fundingCapText, fundingExplanation, fundingScheduleText } from "@/lib/trading/funding";
import { fundingBarText } from "@/lib/trading/fundingRate";
import { SESSION_NOT_AVAILABLE, type SessionAdapter } from "@/lib/trading/sessionAdapter";
import { closedTagText } from "@/lib/trading/sessionOrders";
import { MARGIN_NOT_AVAILABLE, type MarginAdapter } from "@/lib/trading/marginAdapter";
import type { FundingTerms } from "@/lib/trading/types";
import {
  changePercent,
  priceRange,
  rangeStartPrice,
  referencePair,
} from "@/lib/market-data/reference-history";
import { useReferenceHistory } from "@/lib/market-data/useReferenceHistory";
import type { MarketInfo } from "@/lib/market-data/types";
import { MarketMenu } from "@/components/MarketMenu";
import { EarningsSources } from "@/components/EarningsSources";
import { panel } from "@/components/ui/styles";
import { EARNINGS, earningsFor, type MarketEarnings } from "@/lib/market-data/earnings";
import { pastMovesOf } from "@/lib/trading/earningsAhead";
import { pastMovesDetailsLine } from "@/lib/trading/earningsCopy";

type Mark = { price: string; time: number } | null;

/**
 * The price and its change over the past day. The mark is the one price
 * every surface reads; the change comes from the reference history while it
 * is available (this market is too new for its own 24 h figure to mean
 * anything), else from the market's own figure when it has one.
 */
export function PriceHeadline({
  market,
  mark,
  now,
  size = "strip",
}: {
  market: MarketInfo | undefined;
  mark: Mark;
  now: number;
  size?: "strip" | "compact";
}) {
  const reference = useReferenceHistory("1D", market?.id);
  const priceDecimals = market ? shownPriceDecimals(market) : 2;
  const price = mark ? Number(mark.price) : NaN;
  const hasPrice = Number.isFinite(price);
  const age = ageMs(mark?.time, now);
  const stale = isStale(mark?.time, now, STALE_MARK_MS);

  const startPrice = rangeStartPrice(reference.candles);
  const referenceChange = hasPrice ? changePercent(startPrice, price) : null;
  const change = referenceChange ?? market?.change24hPercent ?? null;
  const changeAmount =
    referenceChange !== null && startPrice !== null && hasPrice ? price - startPrice : null;
  const changeColor = change !== null && change < 0 ? "text-danger" : "text-safe";
  const arrow = change !== null && change < 0 ? "▼" : "▲";
  const strip = size === "strip";

  return (
    <div className={`flex min-w-0 ${strip ? "flex-wrap items-baseline gap-x-3" : "flex-col"}`}>
      <span
        className={`tnum text-ink-strong leading-none font-semibold ${
          strip ? "text-[22px]" : "text-[20px]"
        }`}
      >
        {hasPrice ? `$${formatDecimal(price, priceDecimals)}` : "Waiting for price"}
      </span>
      <span className={`tnum flex flex-wrap items-baseline gap-x-2 ${strip ? "" : "mt-1"}`}>
        {change !== null && (
          <span
            className={`${changeColor} ${strip ? "text-[13px]" : "text-[12px]"} font-medium`}
            title={
              referenceChange !== null && reference.product !== null
                ? `Change over the past 24 hours, from the ${referencePair(reference.product)} reference price`
                : "Change over the past 24 hours"
            }
          >
            {arrow}{" "}
            {changeAmount !== null && strip
              ? `$${formatDecimal(Math.abs(changeAmount), priceDecimals)} (${Math.abs(change).toFixed(2)}%)`
              : `${Math.abs(change).toFixed(2)}%`}
          </span>
        )}
        {change !== null && <span className="text-faint text-[11px]">past day</span>}
        {hasPrice && age !== null && (
          <span className={`text-[11px] ${stale ? "text-warning" : "text-faint"}`}>
            {formatUpdatedAge(age)}
          </span>
        )}
      </span>
    </div>
  );
}

export function BarStat({
  label,
  value,
  title,
  note,
}: {
  label: string;
  value: string;
  title?: string;
  note?: string;
}) {
  return (
    <span className="flex flex-col gap-0.5" title={title}>
      <span className="text-faint text-[11px]">{label}</span>
      <span className="text-ink text-[13px]">{value}</span>
      {note && <span className="text-dim text-[11px]">{note}</span>}
    </span>
  );
}

function hasAmount(value: string | null | undefined): boolean {
  const number = Number(value);
  return Number.isFinite(number) && number > 0;
}

/**
 * The full-width bar under the header: one current mark snapshot, shared
 * with the market list and the chart's own last-mark line, so the three
 * never disagree. The market's name opens the markets list.
 */
export function MarketContextBar({
  market,
  mark,
  now,
  quoteSymbol,
  takerFeeBps = ASSUMED_TAKER_FEE_BPS,
  funding,
  wizard,
  markets,
  onSelectMarket,
  viewOnlyIds,
  margin = MARGIN_NOT_AVAILABLE,
  session = SESSION_NOT_AVAILABLE,
}: {
  /** Where the market's trading session comes from; the bar shows no closed tag while it has none. */
  session?: SessionAdapter;
  /** Where the market's current funding rate and next step come from; nothing is shown while it has none. */
  margin?: MarginAdapter;
  wizard?: WizardSpotData | null;
  market: MarketInfo | undefined;
  mark: Mark;
  now: number;
  /** The quote token's name as the venue gives it (nUSD, USDC); empty while not yet known. */
  quoteSymbol: string;
  /** The market account's taker fee in basis points; the assumed one until it is known. */
  takerFeeBps?: number;
  /** The market account's funding schedule; undefined until it is known. */
  funding?: FundingTerms;
  markets: MarketInfo[];
  onSelectMarket: (id: string) => void;
  /** Listed markets this terminal shows but cannot trade here. */
  viewOnlyIds?: ReadonlySet<string>;
}) {
  const [showDetails, setShowDetails] = useState(false);
  const reference = useReferenceHistory("1D", market?.id);
  const dayRange = priceRange(reference.candles);

  if (!market) {
    return (
      <div className={`${panel} text-faint flex h-14 items-center px-4 text-[13px]`}>
        Loading market settings.
      </div>
    );
  }
  const sizeDecimals = sizeDecimalsOf(market);
  const priceDecimals = shownPriceDecimals(market);
  const showVolume = hasAmount(market.volume24h);
  const showOpenInterest = market.kind === "perp" && hasAmount(market.openInterest);
  const isPerp = market.kind === "perp";
  const fundingNow = isPerp ? margin.funding(market.id) : null;
  const fundingRate = fundingNow ? fundingBarText(fundingNow, now) : null;
  const sessionNow = session.session(market.id);
  const closedTag = closedTagText({ open: true }, sessionNow, now);

  return (
    <MarketBarFrame
      market={
        <MarketMenu
          market={market}
          markets={markets}
          selectedMark={mark}
          onSelect={onSelectMarket}
          now={now}
          viewOnlyIds={viewOnlyIds}
          session={session}
          placement="popover"
        />
      }
      price={<PriceHeadline market={market} mark={mark} now={now} />}
      wizard={wizard}
      stats={
        <>
          {closedTag && <span className="text-warning text-[12px]">{closedTag}</span>}
          {dayRange && reference.product !== null && (
            <BarStat
              label={`${referencePair(reference.product)} 24h range`}
              value={`${formatDecimal(dayRange.low, priceDecimals)} - ${formatDecimal(dayRange.high, priceDecimals)}`}
            />
          )}
          {isPerp && <BarStat label="Max leverage" value={`${market.maxLeverage}x`} />}
          {isPerp && <BarStat label="Taker fee" value={`${takerFeeBps / 100}%`} />}
          {isPerp && funding && <BarStat label="Funding" value={fundingScheduleText(funding)} />}
          {fundingRate && (
            <BarStat
              label="Funding rate"
              value={fundingRate.value}
              title={fundingRate.title}
              note={fundingRate.note}
            />
          )}
          {showVolume && (
            <BarStat
              label="24h volume"
              value={`${formatDecimal(market.volume24h, 2)} ${quoteSymbol}`}
            />
          )}
          {showOpenInterest && (
            <BarStat
              label="Open interest"
              value={`${formatDecimal(market.openInterest ?? 0, sizeDecimals)} ${market.base}`}
            />
          )}
        </>
      }
    >
      <button
        type="button"
        className="text-faint tnum shrink-0 text-[11px] underline"
        onClick={() => setShowDetails((value) => !value)}
        aria-expanded={showDetails}
      >
        Market details
      </button>
      {showDetails && (
        <MarketDetails
          market={market}
          funding={funding}
          earnings={earningsFor(EARNINGS, market.id)}
        />
      )}
    </MarketBarFrame>
  );
}

/** What the bar's "Market details" opens: the market's tick and lot, for a perpetual what funding is and what it may cost, and for a stock how far its past earnings moved it. */
export function MarketDetails({
  market,
  funding,
  earnings = null,
}: {
  market: Pick<MarketInfo, "kind" | "tickSize" | "lotSize">;
  funding?: FundingTerms;
  /** The company's earnings, for a market that follows one. */
  earnings?: MarketEarnings | null;
}) {
  const pastMoves = earnings ? pastMovesOf(earnings) : null;
  return (
    <div className="bg-surface border-line-strong rounded-panel tnum absolute top-full right-4 z-10 mt-1 flex max-w-[320px] flex-col gap-1 border p-3 text-left text-[12px] shadow-lg">
      <span className="text-dim">Tick {market.tickSize}</span>
      <span className="text-dim">Lot {market.lotSize}</span>
      {market.kind === "perp" && (
        <>
          {funding && <span className="text-dim">{fundingCapText(funding)}</span>}
          <p className="text-faint border-line-subtle mt-1 border-t pt-2 leading-relaxed">
            {fundingExplanation(funding).join(" ")}
          </p>
        </>
      )}
      {earnings && pastMoves && (
        <div className="border-line-subtle mt-1 border-t pt-2">
          <p className="text-dim">{pastMovesDetailsLine(pastMoves)}</p>
          <EarningsSources earnings={earnings} />
        </div>
      )}
    </div>
  );
}

/**
 * The card's layout: one row, the market and price on the left, stats on the
 * right, and between them the wizard's spot where there is room for it (its
 * text truncates before it can touch either neighbour). When the stats do not
 * fit beside them they move to a second row rather than push past the edge.
 */
export function MarketBarFrame({
  market,
  price,
  stats,
  wizard,
  children,
}: {
  /** Which market, and the way to another. */
  market: ReactNode;
  price: ReactNode;
  stats: ReactNode;
  wizard?: WizardSpotData | null;
  children?: ReactNode;
}) {
  return (
    <div className={`${panel} relative flex flex-wrap items-center gap-x-8 gap-y-2 px-4 py-2.5`}>
      <div className="flex min-w-0 items-center gap-x-4 min-[1360px]:shrink-0">
        {market}
        {price}
      </div>
      {wizard && (
        <div className={`${SHOW_FROM_SPOT_WIDTH} min-w-[300px] flex-1`}>
          <WizardSpot data={wizard} variant="desktop" />
        </div>
      )}
      <div className="tnum ml-auto flex flex-wrap items-center justify-end gap-x-6 gap-y-2 text-right min-[1360px]:shrink-0 min-[1360px]:flex-nowrap">
        {stats}
        {children}
      </div>
    </div>
  );
}
