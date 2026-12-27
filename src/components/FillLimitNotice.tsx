import { formatDecimal } from "@/lib/format";
import { fillLimitNotice } from "@/lib/trading/fillLimit";

/** Under the ticket after an order ended at the most resting orders one order fills against: what filled, why the rest was cancelled, and the rest as a tap. */
export function FillLimitNotice({
  ended,
  baseName,
  sizeDecimals,
  onSendRest,
}: {
  ended: { filled: string; rest: string };
  baseName: string;
  sizeDecimals: number;
  /** Fills the ticket in with the rest, to check and send by hand. */
  onSendRest: () => void;
}) {
  return (
    <div role="status" className="flex flex-col items-center gap-1">
      <p className="text-warning text-center text-[12px]">
        {fillLimitNotice(ended, baseName, sizeDecimals)}
      </p>
      <button
        type="button"
        className="text-ink hover:text-ink-strong tnum text-[12px] underline"
        onClick={onSendRest}
      >
        {`Send the rest (${formatDecimal(ended.rest, sizeDecimals)} ${baseName})`}
      </button>
    </div>
  );
}
