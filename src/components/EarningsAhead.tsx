"use client";

import { useSafeMove } from "@/components/hooks/useSafeMove";
import { EarningsSources } from "@/components/EarningsSources";
import { SafeCutAction } from "@/components/LiquidationHelp";
import type { EarningsAhead as Ahead } from "@/lib/trading/earningsAhead";
import {
  LARGEST_MOVE_LIQUIDATES,
  companyName,
  pastMovesSentence,
  releaseMarketSentence,
  releaseSentence,
} from "@/lib/trading/earningsCopy";
import type { SafeCut } from "@/lib/trading/positionRisk";

/**
 * On a position whose company reports earnings within three days: when, and
 * whether the price moves live through it or jumps at a reopening, how far
 * its past earnings moved the price, and the cut that survives the largest of
 * those moves. The cut is offered only while the market trades, and not when
 * the liquidation help above already offers the same move. Nothing here sends
 * an order: the cut only fills in the order form.
 */
export function EarningsAhead({
  ahead,
  marketName,
  tradable,
  safeCutFor,
  onReduceBy,
}: {
  ahead: Ahead;
  /** The venue's name for the market, if it gives one. */
  marketName: string | undefined;
  /** The market is open now, so the order form can take the cut. */
  tradable: boolean;
  safeCutFor: (percent: number) => SafeCut;
  onReduceBy: (size: string) => void;
}) {
  const [chosen] = useSafeMove();
  const { earnings, release, pastMoves, largestLiquidates, survivePercent } = ahead;
  const marketSentence = releaseMarketSentence(release);
  const offer =
    tradable && survivePercent !== null && survivePercent !== chosen
      ? { percent: survivePercent, cut: safeCutFor(survivePercent) }
      : null;
  return (
    <section
      aria-label="Earnings ahead"
      className="border-line-subtle mt-2 flex flex-col gap-1.5 border-t pt-2"
    >
      <p className="text-ink text-[12px]">
        {releaseSentence(companyName({ name: marketName }, earnings), release)}
      </p>
      {marketSentence && <p className="text-ink text-[12px]">{marketSentence}</p>}
      {pastMoves && (
        <>
          <p className="text-dim tnum text-[12px]">{pastMovesSentence(pastMoves)}</p>
          {largestLiquidates && (
            <p role="status" className="text-warning text-[12px]">
              {LARGEST_MOVE_LIQUIDATES}
            </p>
          )}
          {offer && offer.cut.kind !== "unknown" && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <SafeCutAction cut={offer.cut} percent={offer.percent} onReduceBy={onReduceBy} />
            </div>
          )}
          <EarningsSources earnings={earnings} />
        </>
      )}
    </section>
  );
}

/** The order form's note when an order opens or adds to a position in a stock that reports within three days. It does not stop the order. */
export function TicketEarningsNote({
  ahead,
  marketName,
}: {
  ahead: Ahead;
  marketName: string | undefined;
}) {
  const { earnings, release, pastMoves } = ahead;
  const marketSentence = releaseMarketSentence(release);
  return (
    <div
      role="status"
      className="text-warning bg-surface-raised rounded-tile flex flex-col gap-1 p-2 text-[12px]"
    >
      <p>
        {releaseSentence(companyName({ name: marketName }, earnings), release)}
        {marketSentence && ` ${marketSentence}`}
      </p>
      {pastMoves && (
        <>
          <p className="text-dim tnum">{pastMovesSentence(pastMoves)}</p>
          <EarningsSources earnings={earnings} />
        </>
      )}
    </div>
  );
}
