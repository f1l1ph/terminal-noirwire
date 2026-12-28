import type { PriceCurve } from "@/lib/market-data/curve";
import { FIXED_POINT_SCALE } from "./decimal";
import { priceWithinFillLimit } from "./fillLimit";
import type { PriceForSize, SizeAmount } from "./priceForSize";
import type { TicketSize } from "./ticketSizePrice";
import type { Side } from "./types";

/** The round sizes the ladder always shows, as values in the quote currency. */
export const LADDER_VALUES: readonly bigint[] = [10n, 100n, 500n, 1_000n].map(
  (whole) => whole * FIXED_POINT_SCALE,
);

export interface LadderRow {
  /** The size as a value in the quote currency: a round one, or the ticket's own. */
  value: bigint;
  /** The ticket's own size, priced at its exact quantity. */
  yours: boolean;
  buy: PriceForSize | null;
  sell: PriceForSize | null;
  /** Per side, whether the most resting orders one order fills against left part of the size without a price. */
  cutByFillLimit: { buy: boolean; sell: boolean };
}

/**
 * The price for a few sizes on each side of the house maker's curve, smallest
 * first: the round values, and the ticket's own size where it has one (in
 * place of a round value it equals). On the ticket's own side its own size is
 * priced only up to the ticket's price, as the ticket prices it. Every
 * distance is measured from `markPrice` where that is worse for the trader
 * than the curve's reference (`marketPriceFor`). Where the exchange has a
 * limit on the resting orders one order fills against (`makersPerOrder`),
 * each size is priced only as far as one order fills, as the ticket's
 * estimate is.
 */
export function sizeLadder(
  curve: PriceCurve,
  ticket: TicketSize | null,
  priceDecimals: number,
  quoteDecimals: number,
  markPrice: bigint | null = null,
  makersPerOrder: number | null = null,
): LadderRow[] {
  const row = (value: bigint, size: SizeAmount, yours: boolean): LadderRow => {
    const at = (side: Side) =>
      priceWithinFillLimit({
        curve,
        side,
        size,
        limitPrice: yours && side === ticket?.side ? ticket.limitPrice : null,
        makersPerOrder,
        markPrice,
        priceDecimals,
        quoteDecimals,
      });
    const buy = at("buy");
    const sell = at("sell");
    return {
      value,
      yours,
      buy: buy.estimate,
      sell: sell.estimate,
      cutByFillLimit: { buy: buy.cutByFillLimit, sell: sell.cutByFillLimit },
    };
  };
  const own = ticket !== null && ticket.quantity > 0n ? ticket : null;
  const rows = LADDER_VALUES.filter((value) => value !== own?.notional).map((value) =>
    row(value, { unit: "quote", amount: value }, false),
  );
  if (own) rows.push(row(own.notional, { unit: "base", amount: own.quantity }, true));
  return rows.sort((a, b) => (a.value === b.value ? 0 : a.value < b.value ? -1 : 1));
}
