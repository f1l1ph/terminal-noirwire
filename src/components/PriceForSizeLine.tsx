"use client";

import { useId } from "react";
import { formatFixedPoint, formatMoney } from "@/lib/format";
import { fromFixedPoint } from "@/lib/trading/decimal";
import { FILL_LIMIT_LINE } from "@/lib/trading/fillLimit";
import {
  QUOTE_DISPLAY_DECIMALS,
  bpsAsPercent,
  distanceDirection,
  type PriceForSize,
} from "@/lib/trading/priceForSize";
import type { TicketSizePrice } from "@/lib/trading/ticketSizePrice";
import type { Side } from "@/lib/trading/types";

/** Said under every estimate, so none reads as a promise. */
export const SHOWN_PRICES_SOURCE = "Estimate from the venue's shown prices, not a guarantee.";

interface Units {
  baseName: string;
  quoteUnit: string;
  priceDecimals: number;
  sizeDecimals: number;
}

function priceText(value: bigint, units: Units, rounding: "down" | "up" = "down"): string {
  return formatFixedPoint(value, units.priceDecimals, rounding);
}

/** A level the size reaches is rounded the way worse for the trader, like the average: up for a buyer, down for a seller. */
function againstTrader(side: Side): "down" | "up" {
  return side === "buy" ? "up" : "down";
}

/** The market price is rounded the other way, so the distance from it never reads smaller than it is. */
function inTradersFavour(side: Side): "down" | "up" {
  return side === "buy" ? "down" : "up";
}

function sizeText(value: bigint, units: Units): string {
  return formatFixedPoint(value, units.sizeDecimals);
}

function distanceFromMarket(side: Side, bps: bigint): string {
  const direction = distanceDirection(side, bps);
  return direction ? `${bpsAsPercent(bps)} ${direction} the market price` : "at the market price";
}

function headline(result: TicketSizePrice, side: Side, quantity: bigint, units: Units): string {
  const { estimate } = result;
  const of = (filled: bigint) =>
    `${sizeText(filled, units)} of ${sizeText(quantity, units)} ${units.baseName}`;
  if (!estimate) {
    return result.orderType === "limit"
      ? "No shown price reaches your limit, so it would not fill now."
      : "No shown price is inside your worst price, so there is no estimate for this size.";
  }
  if (result.orderType === "limit") {
    return result.fill === "partial"
      ? `At the shown prices only ${of(estimate.filledBase)} would fill now.`
      : `At the shown prices it would fill now in full, at about ${priceText(estimate.averagePrice, units)} per ${units.baseName}.`;
  }
  if (result.cutByFillLimit) {
    return `Only ${of(estimate.filledBase)} can fill in one order at the shown prices.`;
  }
  if (result.fill === "partial") {
    return result.cutByPrice
      ? `Only ${of(estimate.filledBase)} fits inside your worst price at the shown prices.`
      : `Only ${of(estimate.filledBase)} has a shown price right now.`;
  }
  const distance =
    estimate.distanceBps === null ? "" : `, ${distanceFromMarket(side, estimate.distanceBps)}`;
  return `About ${priceText(estimate.averagePrice, units)} per ${units.baseName} for this size${distance}.`;
}

function uncoveredLabel(result: TicketSizePrice): string {
  if (result.cutByFillLimit) return "Not filling in this order";
  if (result.orderType === "limit") return "Not filling now";
  return result.cutByPrice ? "Outside your worst price" : "Without a shown price";
}

function breakdown(
  result: TicketSizePrice,
  estimate: PriceForSize,
  side: Side,
  units: Units,
): { label: string; value: string }[] {
  const priced = (value: bigint, rounding: "down" | "up" = "down") =>
    `${priceText(value, units, rounding)} ${units.quoteUnit}`.trim();
  const rows = [
    { label: "Average price", value: priced(estimate.averagePrice) },
    {
      label: "Furthest price reached",
      value: priced(estimate.worstPrice, againstTrader(side)),
    },
  ];
  if (estimate.marketPrice !== null) {
    rows.push({
      label: "Market price",
      value: priced(estimate.marketPrice, inTradersFavour(side)),
    });
  }
  if (estimate.distanceBps !== null) {
    const direction = distanceDirection(side, estimate.distanceBps);
    const magnitude = estimate.distanceBps < 0n ? -estimate.distanceBps : estimate.distanceBps;
    rows.push({
      label: "From the market price",
      value: direction ? `${bpsAsPercent(magnitude)} ${direction} (${magnitude} bps)` : "None",
    });
  }
  if (estimate.distanceCost !== null) {
    rows.push({
      label: "Cost against the market price",
      value:
        estimate.distanceCost > 0n
          ? formatMoney(
              fromFixedPoint(estimate.distanceCost, QUOTE_DISPLAY_DECIMALS),
              units.quoteUnit,
            )
          : "None",
    });
  }
  if (estimate.uncovered > 0n) {
    rows.push({
      label: uncoveredLabel(result),
      value: `${sizeText(estimate.uncovered, units)} ${units.baseName}`,
    });
  }
  return rows;
}

/**
 * The order ticket's one line on the price its size gets at the house maker's
 * shown prices, with the figures behind it one click away. Whether those
 * figures are open is kept by the ticket, so they stay open while the line
 * briefly has no curve to show.
 */
export function PriceForSizeLine({
  result,
  side,
  quantity,
  baseName,
  quoteUnit,
  priceDecimals,
  sizeDecimals,
  detailsOpen: open,
  onDetailsOpenChange,
  fillableSize = null,
  onUseFillable,
}: {
  result: TicketSizePrice;
  side: Side;
  /** The ticket's size in base units. */
  quantity: bigint;
  detailsOpen: boolean;
  onDetailsOpenChange: (open: boolean) => void;
  /** The size one order can fill, in base units, where the limit on resting orders cut the ticket's size (`fillableSize`). */
  fillableSize?: bigint | null;
  /** Puts that size in the ticket; no tap is offered without it. */
  onUseFillable?: () => void;
} & Units) {
  const detailsId = useId();
  const units = { baseName, quoteUnit, priceDecimals, sizeDecimals };
  const { estimate } = result;
  return (
    <div className="flex flex-col gap-1" aria-label="Price for your size" role="group">
      <p className="tnum text-ink text-[13px]">{headline(result, side, quantity, units)}</p>
      {result.cutByFillLimit && (
        <div className="flex items-baseline justify-between gap-2">
          <p className="text-warning text-[12px]">{FILL_LIMIT_LINE}</p>
          {fillableSize !== null && onUseFillable && (
            <button
              type="button"
              className="text-ink hover:text-ink-strong tnum shrink-0 text-[12px] underline"
              onClick={onUseFillable}
            >
              {`Use ${sizeText(fillableSize, units)} ${baseName}`}
            </button>
          )}
        </div>
      )}
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-faint text-[11px]">{SHOWN_PRICES_SOURCE}</p>
        {estimate && (
          <button
            type="button"
            className="text-faint hover:text-ink shrink-0 text-[11px] underline"
            aria-expanded={open}
            aria-controls={detailsId}
            onClick={() => onDetailsOpenChange(!open)}
          >
            Details
          </button>
        )}
      </div>
      {estimate && open && (
        <div id={detailsId} className="bg-surface-raised rounded-tile flex flex-col gap-1.5 p-2">
          <dl className="flex flex-col gap-1 text-[12px]">
            {breakdown(result, estimate, side, units).map((row) => (
              <div key={row.label} className="flex justify-between gap-3">
                <dt className="text-faint">{row.label}</dt>
                <dd className="tnum text-ink text-right">{row.value}</dd>
              </div>
            ))}
          </dl>
          <p className="text-faint text-[11px]">
            The venue&apos;s market maker shows these prices. Other traders&apos; orders are
            private, so they are not part of this estimate.
          </p>
        </div>
      )}
    </div>
  );
}
