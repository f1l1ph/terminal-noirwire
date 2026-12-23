import type { CloseWindow } from "@/lib/trading/closeHold";
import { closeWindowSentence } from "@/lib/trading/closeHoldCopy";

/**
 * On a position whose market closes for long within a day, or is closed:
 * when it closes and reopens, and that the price can jump in between. A
 * closed market about to reopen gets one quiet line. The card's own buttons
 * and the liquidation help above it carry the actions.
 */
export function HoldingThroughClose({ closure, now }: { closure: CloseWindow; now: number }) {
  const sentence = closeWindowSentence(closure, now);
  return (
    <section
      aria-label="Holding through the close"
      className="border-line-subtle mt-2 flex flex-col gap-1.5 border-t pt-2"
    >
      {closure.kind === "closing" ? (
        <p className="text-ink text-[12px]">{sentence}</p>
      ) : closure.kind === "closed" ? (
        <p role="status" className="text-warning text-[12px]">
          {sentence}
        </p>
      ) : (
        <p className="text-dim text-[12px]">{sentence}</p>
      )}
    </section>
  );
}
