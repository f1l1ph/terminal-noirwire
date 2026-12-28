import { formatFixedPoint } from "@/lib/format";
import type { PriceCurve } from "@/lib/market-data/curve";
import { shownPriceDecimals } from "@/lib/market-data/precision";
import { sessionAt } from "@/lib/market-data/session";
import type { MarketInfo } from "@/lib/market-data/types";
import {
  QUOTE_DISPLAY_DECIMALS,
  bpsAsPercent,
  distanceDirection,
  marketPriceFor,
  type PriceForSize,
} from "@/lib/trading/priceForSize";
import { FILL_LIMIT_LINE, makersPerOrder } from "@/lib/trading/fillLimit";
import { sizeLadder } from "@/lib/trading/sizeLadder";
import type { TicketSize } from "@/lib/trading/ticketSizePrice";
import type { Side } from "@/lib/trading/types";
import { sectionLabel } from "@/components/ui/styles";
import { useNextLayout } from "@/components/UpgradePause";

/** Everything the panel says while there are no shown prices to price from. */
export const NO_SHOWN_PRICES =
  "No shown prices right now. Your order still goes to the private book.";

/** Beside a price: how much of the size has one when not all of it does, else its signed distance from the market price (plus is above it). */
function cellNote(estimate: PriceForSize, side: Side): string | null {
  if (estimate.uncovered > 0n) return `${formatFixedPoint(estimate.filledQuote, 0)} only`;
  if (estimate.distanceBps === null) return null;
  const direction = distanceDirection(side, estimate.distanceBps);
  const percent = bpsAsPercent(estimate.distanceBps);
  return direction === null ? percent : `${direction === "above" ? "+" : "-"}${percent}`;
}

/** The hover line on a size only part of which has a price. */
function partNoteTitle(estimate: PriceForSize, cutByFillLimit: boolean): string | undefined {
  if (estimate.uncovered <= 0n) return undefined;
  return cutByFillLimit ? FILL_LIMIT_LINE : "Only this much of the size has a shown price";
}

function PriceCell({
  estimate,
  side,
  priceDecimals,
  cutByFillLimit,
}: {
  estimate: PriceForSize | null;
  side: Side;
  priceDecimals: number;
  cutByFillLimit: boolean;
}) {
  if (!estimate) return <td className="text-faint py-1 text-right whitespace-nowrap">No price</td>;
  const note = cellNote(estimate, side);
  return (
    <td className="py-1 text-right whitespace-nowrap">
      <span className="text-ink">{formatFixedPoint(estimate.averagePrice, priceDecimals)}</span>
      {note && (
        <span
          className="text-faint ml-0.5 text-[10px]"
          title={partNoteTitle(estimate, cutByFillLimit)}
        >
          {note}
        </span>
      )}
    </td>
  );
}

/**
 * The price a few sizes get on each side of the house market maker's shown
 * prices, the ticket's own size among them. Not an order book: it shows no
 * resting order, no level and no depth, only what a size would pay or get.
 */
export function PriceForSizePanel({
  market,
  curve,
  markPrice,
  ticketSize,
  quoteSymbol,
  now,
  bordered = false,
}: {
  market: MarketInfo | undefined;
  /** The curve to price from, null while there is none to trust. */
  curve: PriceCurve | null;
  /** The live mark, null while no fresh one is known. */
  markPrice: bigint | null;
  ticketSize: TicketSize | null;
  quoteSymbol: string;
  now: number;
  /** True on the phone, where it renders standalone; the desktop panel frame already names it. */
  bordered?: boolean;
}) {
  const makers = makersPerOrder(useNextLayout());
  const live = market && curve && sessionAt(market, now).open ? curve : null;
  const priceDecimals = market ? shownPriceDecimals(market) : 2;
  const ladder = live
    ? sizeLadder(live, ticketSize, priceDecimals, QUOTE_DISPLAY_DECIMALS, markPrice, makers)
    : [];
  const cutByFillLimit = ladder.some((row) => row.cutByFillLimit.buy || row.cutByFillLimit.sell);
  const buyFrom = live && marketPriceFor(live, "buy", markPrice);
  const sellFrom = live && marketPriceFor(live, "sell", markPrice);
  return (
    <section
      aria-label="Price for your size"
      className={`flex flex-col ${bordered ? "bg-surface border-line-subtle rounded-panel border" : ""}`}
    >
      {bordered && (
        <p className={`${sectionLabel} border-line-subtle border-b px-3 py-1.5`}>
          Price for your size
        </p>
      )}
      {live ? (
        <div className="flex flex-col gap-1.5 px-1.5 py-2">
          {buyFrom && sellFrom && (
            <p className="text-faint tnum text-[11px]">
              Market price {formatFixedPoint(buyFrom, priceDecimals)}
              {sellFrom !== buyFrom &&
                ` to ${formatFixedPoint(sellFrom, priceDecimals, "up")}`}{" "}
              {quoteSymbol}
            </p>
          )}
          <table className="tnum w-full text-[11px]">
            <thead>
              <tr className="text-faint text-[11px]">
                <th scope="col" className="pb-1 text-left font-normal">
                  Size{quoteSymbol && ` (${quoteSymbol})`}
                </th>
                <th scope="col" className="pb-1 text-right font-normal">
                  Buy at
                </th>
                <th scope="col" className="pb-1 text-right font-normal">
                  Sell at
                </th>
              </tr>
            </thead>
            <tbody>
              {ladder.map((row) => (
                <tr
                  key={`${row.yours ? "yours" : "round"}-${row.value}`}
                  aria-current={row.yours ? "true" : undefined}
                  className={`border-line-subtle border-t ${row.yours ? "bg-elevated" : ""}`}
                >
                  <th scope="row" className="py-1 text-left font-normal whitespace-nowrap">
                    <span className="text-ink">
                      {formatFixedPoint(row.value, row.yours ? QUOTE_DISPLAY_DECIMALS : 0)}
                    </span>
                    {row.yours && (
                      <span className="text-ink-strong border-line-strong ml-1 rounded-full border px-1 text-[10px]">
                        yours
                      </span>
                    )}
                  </th>
                  <PriceCell
                    estimate={row.buy}
                    side="buy"
                    priceDecimals={priceDecimals}
                    cutByFillLimit={row.cutByFillLimit.buy}
                  />
                  <PriceCell
                    estimate={row.sell}
                    side="sell"
                    priceDecimals={priceDecimals}
                    cutByFillLimit={row.cutByFillLimit.sell}
                  />
                </tr>
              ))}
            </tbody>
          </table>
          {cutByFillLimit && <p className="text-warning text-[11px]">{FILL_LIMIT_LINE}</p>}
          <p className="text-faint text-[11px]">
            Estimates from the venue&apos;s shown prices, not a guarantee. The percent is the
            distance from the market price
            {sellFrom !== buyFrom && ", for a buy from the lower and for a sell from the higher"}.
            Other traders&apos; orders are private and not included.
          </p>
        </div>
      ) : (
        <p className="text-faint p-3 text-[13px]">{NO_SHOWN_PRICES}</p>
      )}
    </section>
  );
}
