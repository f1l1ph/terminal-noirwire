import { formatDecimal } from "@/lib/format";
import type { TicketLiquidation } from "@/lib/trading/ticketSizing";

function liquidationText(
  liquidation: TicketLiquidation,
  price: string,
  afterOrder: boolean,
): string {
  if (liquidation.kind === "otherPositions") {
    return "The liquidation price depends on your other open positions.";
  }
  if (afterOrder) {
    return liquidation.kind === "price"
      ? `Your whole position liquidates near ${price} after this order (est.)`
      : "No liquidation price for your whole position after this order (est.)";
  }
  return liquidation.kind === "price"
    ? `Liquidates near ${price} (est.)`
    : "No liquidation price at this size (est.)";
}

/** The ticket's estimate of the price that would liquidate the order, or why there is none. */
export function TicketLiquidationLine({
  liquidation,
  decimals,
  quoteUnit,
  afterOrder = false,
}: {
  liquidation: TicketLiquidation;
  decimals: number;
  quoteUnit: string;
  /** A position is already held on the market: the estimate is for it and the order together. */
  afterOrder?: boolean;
}) {
  const price =
    liquidation.kind === "price"
      ? `${formatDecimal(liquidation.price, decimals)} ${quoteUnit}`
      : "";
  return (
    <p className="text-dim tnum mt-2 text-[12px]">
      {liquidationText(liquidation, price, afterOrder)}
    </p>
  );
}
