import { formatDecimal } from "@/lib/format";
import type { TicketLiquidation } from "@/lib/trading/ticketSizing";

/** The ticket's estimate of the price that would liquidate the order, or why there is none. */
export function TicketLiquidationLine({
  liquidation,
  decimals,
  quoteUnit,
}: {
  liquidation: TicketLiquidation;
  decimals: number;
  quoteUnit: string;
}) {
  return (
    <p className="text-dim tnum mt-2 text-[12px]">
      {liquidation.kind === "price"
        ? `Liquidates near ${formatDecimal(liquidation.price, decimals)} ${quoteUnit} (est.)`
        : liquidation.kind === "otherPositions"
          ? "The liquidation price depends on your other open positions."
          : "No liquidation price at this size (est.)"}
    </p>
  );
}
