import { formatDecimal } from "@/lib/format";
import type { PriceCurve } from "@/lib/market-data/curve";
import { shownPriceDecimals } from "@/lib/market-data/precision";
import { sessionAt } from "@/lib/market-data/session";
import type { MarketInfo } from "@/lib/market-data/types";
import { fromFixedPoint } from "@/lib/trading/decimal";
import { bpsAsPercent, distanceDirection, type PriceForSize } from "@/lib/trading/priceForSize";
import { sizeLadder } from "@/lib/trading/sizeLadder";
import type { TicketSize } from "@/lib/trading/ticketSizePrice";
import type { Side } from "@/lib/trading/types";
import { sectionLabel } from "@/components/ui/styles";

/** Everything the panel says while there are no shown prices to price from. */
export const NO_SHOWN_PRICES =
  "No shown prices right now. Your order still goes to the private book.";

const QUOTE_DECIMALS = 2;

function wholeQuote(value: bigint, decimals: number): string {
  return formatDecimal(fromFixedPoint(value, decimals), decimals);
}

/** Under a price: how much of the size has one when not all of it does, else its distance from the market price. */
function cellNote(estimate: PriceForSize, side: Side): string | null {
  if (estimate.uncovered > 0n) return `only ${wholeQuote(estimate.filledQuote, 0)} shown`;
  if (estimate.distanceBps === null) return null;
  const direction = distanceDirection(side, estimate.distanceBps);
  return direction ? `${bpsAsPercent(estimate.distanceBps)} ${direction}` : "at market";
}

function PriceCell({
  estimate,
  side,
  priceDecimals,
}: {
  estimate: PriceForSize | null;
  side: Side;
  priceDecimals: number;
}) {
  if (!estimate) return <td className="text-faint py-1.5 text-right align-top">No price</td>;
  const note = cellNote(estimate, side);
  return (
    <td className="py-1.5 text-right align-top">
      <span className="text-ink block">{wholeQuote(estimate.averagePrice, priceDecimals)}</span>
      {note && <span className="text-faint block text-[11px]">{note}</span>}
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
  ticketSize,
  quoteSymbol,
  now,
  bordered = false,
}: {
  market: MarketInfo | undefined;
  /** The curve to price from, null while there is none to trust. */
  curve: PriceCurve | null;
  ticketSize: TicketSize | null;
  quoteSymbol: string;
  now: number;
  /** True on the phone, where it renders standalone; the desktop panel frame already names it. */
  bordered?: boolean;
}) {
  const live = market && curve && sessionAt(market, now).open ? curve : null;
  const priceDecimals = market ? shownPriceDecimals(market) : 2;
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
        <div className="flex flex-col gap-2 p-3">
          {live.referencePrice !== null && (
            <p className="text-faint tnum text-[11px]">
              Market price {wholeQuote(live.referencePrice, priceDecimals)} {quoteSymbol}
            </p>
          )}
          <table className="tnum w-full text-[12px]">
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
              {sizeLadder(live, ticketSize, priceDecimals, QUOTE_DECIMALS).map((row) => (
                <tr
                  key={`${row.yours ? "yours" : "round"}-${row.value}`}
                  aria-current={row.yours ? "true" : undefined}
                  className={`border-line-subtle border-t ${row.yours ? "bg-elevated" : ""}`}
                >
                  <th scope="row" className="py-1.5 text-left align-top font-normal">
                    <span className="text-ink">
                      {wholeQuote(row.value, row.yours ? QUOTE_DECIMALS : 0)}
                    </span>
                    {row.yours && (
                      <span className="text-ink-strong border-line-strong ml-1.5 rounded-full border px-1.5 py-0.5 text-[10px]">
                        yours
                      </span>
                    )}
                  </th>
                  <PriceCell estimate={row.buy} side="buy" priceDecimals={priceDecimals} />
                  <PriceCell estimate={row.sell} side="sell" priceDecimals={priceDecimals} />
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-faint text-[11px]">
            Estimates from the venue&apos;s shown prices, not a guarantee. Other traders&apos;
            orders are private and not included.
          </p>
        </div>
      ) : (
        <p className="text-faint p-3 text-[13px]">{NO_SHOWN_PRICES}</p>
      )}
    </section>
  );
}
