"use client";

import { useId, useState } from "react";
import { formatDecimal, formatMoney } from "@/lib/format";
import { fromFixedPoint } from "@/lib/trading/decimal";
import { bpsAsPercent, distanceDirection, type PriceForSize } from "@/lib/trading/priceForSize";
import type { TicketSizePrice } from "@/lib/trading/ticketSizePrice";
import type { Side } from "@/lib/trading/types";

/** Said under every estimate, so none reads as a promise. */
export const SHOWN_PRICES_SOURCE = "Estimate from the venue's shown prices, not a guarantee.";

const QUOTE_DECIMALS = 2;

interface Units {
  baseName: string;
  quoteUnit: string;
  priceDecimals: number;
  sizeDecimals: number;
}

function priceText(value: bigint, units: Units): string {
  return formatDecimal(fromFixedPoint(value, units.priceDecimals), units.priceDecimals);
}

function sizeText(value: bigint, units: Units): string {
  return formatDecimal(fromFixedPoint(value, units.sizeDecimals), units.sizeDecimals);
}

function distanceFromMarket(side: Side, bps: bigint): string {
  const direction = distanceDirection(side, bps);
  return direction ? `${bpsAsPercent(bps)} ${direction} the market price` : "at the market price";
}

function headline(result: TicketSizePrice, side: Side, quantity: bigint, units: Units): string {
  const { estimate } = result;
  const of = (filled: bigint) =>
    `${sizeText(filled, units)} of ${sizeText(quantity, units)} ${units.baseName}`;
  if (!estimate) return "No shown price reaches your limit, so it would not fill now.";
  if (result.orderType === "limit") {
    return result.fill === "partial"
      ? `At the shown prices only ${of(estimate.filledBase)} would fill now.`
      : `At the shown prices it would fill now in full, at about ${priceText(estimate.averagePrice, units)} per ${units.baseName}.`;
  }
  if (result.fill === "partial")
    return `Only ${of(estimate.filledBase)} has a shown price right now.`;
  const distance =
    estimate.distanceBps === null ? "" : `, ${distanceFromMarket(side, estimate.distanceBps)}`;
  return `About ${priceText(estimate.averagePrice, units)} per ${units.baseName} for this size${distance}.`;
}

function breakdown(
  result: TicketSizePrice,
  estimate: PriceForSize,
  side: Side,
  referencePrice: bigint | null,
  units: Units,
): { label: string; value: string }[] {
  const priced = (value: bigint) => `${priceText(value, units)} ${units.quoteUnit}`.trim();
  const rows = [
    { label: "Average price", value: priced(estimate.averagePrice) },
    { label: "Furthest price reached", value: priced(estimate.worstPrice) },
  ];
  if (referencePrice !== null) rows.push({ label: "Market price", value: priced(referencePrice) });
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
          ? formatMoney(fromFixedPoint(estimate.distanceCost, QUOTE_DECIMALS), units.quoteUnit)
          : "None",
    });
  }
  if (estimate.uncovered > 0n) {
    rows.push({
      label: result.orderType === "limit" ? "Not filling now" : "Without a shown price",
      value: `${sizeText(estimate.uncovered, units)} ${units.baseName}`,
    });
  }
  return rows;
}

/**
 * The order ticket's one line on the price its size gets at the house maker's
 * shown prices, with the figures behind it one click away.
 */
export function PriceForSizeLine({
  result,
  side,
  quantity,
  referencePrice,
  baseName,
  quoteUnit,
  priceDecimals,
  sizeDecimals,
}: {
  result: TicketSizePrice;
  side: Side;
  /** The ticket's size in base units. */
  quantity: bigint;
  /** The price the curve was quoted around. */
  referencePrice: bigint | null;
} & Units) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const units = { baseName, quoteUnit, priceDecimals, sizeDecimals };
  const { estimate } = result;
  return (
    <div className="flex flex-col gap-1" aria-label="Price for your size" role="group">
      <p className="tnum text-ink text-[13px]">{headline(result, side, quantity, units)}</p>
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-faint text-[11px]">{SHOWN_PRICES_SOURCE}</p>
        {estimate && (
          <button
            type="button"
            className="text-faint hover:text-ink shrink-0 text-[11px] underline"
            aria-expanded={open}
            aria-controls={detailsId}
            onClick={() => setOpen((value) => !value)}
          >
            Details
          </button>
        )}
      </div>
      {estimate && open && (
        <div id={detailsId} className="bg-surface-raised rounded-tile flex flex-col gap-1.5 p-2">
          <dl className="flex flex-col gap-1 text-[12px]">
            {breakdown(result, estimate, side, referencePrice, units).map((row) => (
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
