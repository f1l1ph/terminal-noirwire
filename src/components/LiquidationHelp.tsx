"use client";

import { useSafeMove } from "@/components/hooks/useSafeMove";
import { btnGhost } from "@/components/ui/styles";
import { useNextLayout } from "@/components/UpgradePause";
import { UNAVAILABLE } from "@/lib/format";
import { SAFE_MOVE_PRESETS, type SafeMovePercent } from "@/lib/layout/safeMove";
import {
  FUNDING_NOTE,
  ISOLATED_LEFT_OUT,
  ISOLATED_MOVE_BASIS,
  MOVE_BASIS,
  ROOM_BASIS,
  ROOM_UNAVAILABLE,
  UNPRICED_NOTE,
  cannotSurviveSentence,
  isolatedAdvice,
  isolatedMoveSentence,
  moveSentence,
  penaltySentence,
  roomAdvice,
  roomSentence,
  safeCutLabel,
  survivesSentence,
} from "@/lib/trading/liquidationCopy";
import type { LiquidationMove, LiquidationRoom, RoomLevel } from "@/lib/trading/liquidationRoom";
import type { SafeCut } from "@/lib/trading/positionRisk";

const LEVEL_TONE: Record<RoomLevel, string> = {
  normal: "text-ink",
  warning: "text-warning",
  danger: "text-danger",
};

function ShortRoomNote({ level, text }: { level: RoomLevel; text: string }) {
  return (
    <p
      role={level === "danger" ? "alert" : "status"}
      className={`${LEVEL_TONE[level]} text-[12px]`}
    >
      {text}
    </p>
  );
}

/** How much more the whole account can lose before liquidation, in the warning or danger tone once that runs short. */
export function RoomLine({
  room,
  quoteSymbol,
  withNote,
  isolatedLeftOut = false,
}: {
  room: LiquidationRoom;
  quoteSymbol: string;
  /** Shows the funding note under the line, not only in its tooltip. */
  withNote: boolean;
  /** The account also holds isolated positions, which the line leaves out. */
  isolatedLeftOut?: boolean;
}) {
  const basis = useNextLayout() ? `${ROOM_BASIS} ${UNPRICED_NOTE}` : ROOM_BASIS;
  const isolatedNote = isolatedLeftOut && (
    <p className="text-faint text-[11px]">{ISOLATED_LEFT_OUT}</p>
  );
  if (room.kind === "unknown") {
    return (
      <div className="flex flex-col gap-0.5">
        <p className="text-dim tnum text-[13px]" title={ROOM_UNAVAILABLE}>
          Room before liquidation{" "}
          <span className="text-ink underline decoration-dotted">{UNAVAILABLE}</span>
        </p>
        {isolatedNote}
      </div>
    );
  }
  const advice = roomAdvice(room);
  const penalty = penaltySentence(room, quoteSymbol);
  return (
    <div className="flex flex-col gap-0.5">
      <p className={`${LEVEL_TONE[room.level]} tnum text-[13px]`} title={basis}>
        <span className="underline decoration-dotted">{roomSentence(room, quoteSymbol)}</span>
      </p>
      {penalty && <p className="text-dim tnum text-[12px]">{penalty}</p>}
      {isolatedNote}
      {advice && <ShortRoomNote level={room.level} text={advice} />}
      {withNote && <p className="text-faint text-[11px]">{FUNDING_NOTE}</p>}
    </div>
  );
}

/** The card's one action: a reduce-only order sized to survive the chosen move, or why there is none. */
export function SafeCutAction({
  cut,
  percent,
  onReduceBy,
}: {
  cut: SafeCut;
  percent: number;
  onReduceBy: (size: string) => void;
}) {
  switch (cut.kind) {
    case "cut":
      return (
        <button
          type="button"
          className={`${btnGhost} text-[12px]`}
          onClick={() => onReduceBy(cut.size)}
        >
          {safeCutLabel(percent)}
        </button>
      );
    case "survives":
      return <p className="text-dim text-[12px]">{survivesSentence(percent)}</p>;
    case "cannot":
      return <p className="text-dim text-[12px]">{cannotSurviveSentence(percent)}</p>;
    case "unknown":
      return null;
  }
}

function SafeMoveChooser({
  percent,
  onChoose,
}: {
  percent: SafeMovePercent;
  onChoose: (percent: SafeMovePercent) => void;
}) {
  return (
    <div className="flex items-center gap-1.5" role="group" aria-label="Move to survive">
      <span className="text-faint text-[11px]">Survive a move of</span>
      {SAFE_MOVE_PRESETS.map((preset) => (
        <button
          key={preset}
          type="button"
          aria-pressed={preset === percent}
          onClick={() => onChoose(preset)}
          className={`rounded-tile tnum min-h-11 min-w-11 border px-2 text-[12px] ${
            preset === percent
              ? "bg-elevated text-ink-strong border-line-strong"
              : "border-line text-dim hover:bg-surface-raised"
          }`}
        >
          {preset}%
        </button>
      ))}
    </div>
  );
}

/**
 * Under a position's figures: how far this market can move before the
 * account is liquidated, the short-room warning when the account is close
 * and this market can take it there, and the cut that survives the chosen
 * move. Nothing here sends an order: the cut only fills in the order form.
 */
export function PositionLiquidationHelp({
  move,
  level,
  safeCutFor,
  onReduceBy,
}: {
  move: LiquidationMove;
  /** The whole account's room level; null when its room is unknown. */
  level: RoomLevel | null;
  safeCutFor: (percent: SafeMovePercent) => SafeCut;
  onReduceBy: (size: string) => void;
}) {
  const [percent, choosePercent] = useSafeMove();
  const sentence = moveSentence(move);
  const cut = safeCutFor(percent);
  const canTakeAccount = move.kind === "move" || move.kind === "reached";
  const short = canTakeAccount && (level === "warning" || level === "danger");
  const tone = short ? LEVEL_TONE[level] : "text-dim";
  if (sentence === null && cut.kind === "unknown") return null;
  return (
    <div className="mt-2 flex flex-col gap-1.5">
      {sentence && (
        <p className={`${tone} text-[12px]`} title={MOVE_BASIS}>
          <span className="underline decoration-dotted">{sentence}</span>
        </p>
      )}
      {cut.kind !== "unknown" && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <SafeMoveChooser percent={percent} onChoose={choosePercent} />
          <SafeCutAction cut={cut} percent={percent} onReduceBy={onReduceBy} />
        </div>
      )}
    </div>
  );
}

/**
 * Under an isolated position's figures: how far this market can move before
 * the position's own margin is liquidated, and what to do once it runs short.
 * The account-wide cut chooser is left out, since the rest of the account
 * does not back this position.
 */
export function IsolatedLiquidationHelp({
  move,
  level,
}: {
  move: LiquidationMove;
  /** The position's own room level; null when it cannot be read. */
  level: RoomLevel | null;
}) {
  const sentence = isolatedMoveSentence(move);
  const advice = isolatedAdvice(move, level);
  const tone = level === "warning" || level === "danger" ? LEVEL_TONE[level] : "text-dim";
  if (sentence === null) return null;
  return (
    <div className="mt-2 flex flex-col gap-1">
      <p className={`${tone} text-[12px]`} title={ISOLATED_MOVE_BASIS}>
        <span className="underline decoration-dotted">{sentence}</span>
      </p>
      {advice && level && <ShortRoomNote level={level} text={advice} />}
    </div>
  );
}
