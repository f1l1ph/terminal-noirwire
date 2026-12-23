"use client";

import { useSafeMove } from "@/components/hooks/useSafeMove";
import { SafeCutAction } from "@/components/LiquidationHelp";
import { btnGhost } from "@/components/ui/styles";
import type { MarketEarnings } from "@/lib/market-data/earnings";
import type { CloseHold } from "@/lib/trading/closeHold";
import {
  LARGEST_MOVE_LIQUIDATES,
  closeWindowSentence,
  companyName,
  pastMovesSentence,
  releaseSentence,
  sourceLinks,
  sourcesSentence,
} from "@/lib/trading/closeHoldCopy";
import type { SafeCut } from "@/lib/trading/positionRisk";

function Sources({ earnings }: { earnings: MarketEarnings }) {
  return (
    <details className="text-faint text-[11px]">
      <summary className="hover:text-ink min-h-11 cursor-pointer content-center">
        {sourcesSentence(earnings.updated)} <span className="underline">Sources</span>
      </summary>
      <ul className="flex flex-col gap-1 pb-1">
        {sourceLinks(earnings).map((link, index) => (
          <li key={`${index}-${link.url}`}>
            <a
              href={link.url}
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-ink underline"
            >
              {link.label}
            </a>
          </li>
        ))}
      </ul>
    </details>
  );
}

/**
 * On a position whose market closes within a day, or is closed: when it
 * reopens, the company's earnings if they land while it is shut, how far
 * its past earnings moved the price, and the cut that survives the largest
 * of those moves. Nothing here sends an order: the cut only fills in the
 * order form, and the close asks for confirmation as usual. While the
 * market is closed no order can be placed, so neither is offered.
 */
export function HoldingThroughClose({
  hold,
  marketName,
  earnings,
  now,
  safeCutFor,
  onReduceBy,
  onClose,
}: {
  hold: CloseHold;
  /** The venue's name for the market, if it gives one. */
  marketName: string | undefined;
  earnings: MarketEarnings | null;
  now: number;
  safeCutFor: (percent: number) => SafeCut;
  onReduceBy: (size: string) => void;
  onClose: () => void;
}) {
  const [chosen] = useSafeMove();
  const percent = hold.survivePercent ?? chosen;
  const tradable = hold.window.kind === "closing";
  const windowSentence = closeWindowSentence(hold.window, now);
  return (
    <section
      aria-label="Holding through the close"
      className="border-line-subtle mt-2 flex flex-col gap-1.5 border-t pt-2"
    >
      {tradable ? (
        <p className="text-ink text-[12px]">{windowSentence}</p>
      ) : (
        <p role="status" className="text-warning text-[12px]">
          {windowSentence}
        </p>
      )}
      {earnings && hold.release && (
        <p className="text-ink text-[12px]">
          {releaseSentence(
            companyName({ name: marketName }, earnings),
            hold.release,
            hold.window,
            now,
          )}
        </p>
      )}
      {earnings && hold.pastMoves && (
        <>
          <p className="text-dim tnum text-[12px]">{pastMovesSentence(hold.pastMoves)}</p>
          {hold.largestLiquidates && (
            <p role="status" className="text-warning text-[12px]">
              {LARGEST_MOVE_LIQUIDATES}
            </p>
          )}
          <Sources earnings={earnings} />
        </>
      )}
      {tradable && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <SafeCutAction cut={safeCutFor(percent)} percent={percent} onReduceBy={onReduceBy} />
          <button type="button" className={`${btnGhost} text-[12px]`} onClick={onClose}>
            Close position
          </button>
        </div>
      )}
    </section>
  );
}
