import { readChoice, writeChoice, type ChoiceStorage } from "./persistedStore";

/**
 * The move against a position, in percent, that its "Reduce to survive"
 * action sizes the cut for: one of three presets, 10 until chosen, kept for
 * this browser session.
 */
export const SAFE_MOVE_STORAGE_KEY = "noirwire-terminal-safe-move";

export const SAFE_MOVE_PRESETS = [5, 10, 20] as const;

export type SafeMovePercent = (typeof SAFE_MOVE_PRESETS)[number];

export const DEFAULT_SAFE_MOVE: SafeMovePercent = 10;

function parseSafeMove(raw: string | null): SafeMovePercent {
  return SAFE_MOVE_PRESETS.find((preset) => String(preset) === raw) ?? DEFAULT_SAFE_MOVE;
}

export function loadSafeMove(storage: ChoiceStorage | null): SafeMovePercent {
  return readChoice(storage, SAFE_MOVE_STORAGE_KEY, parseSafeMove, DEFAULT_SAFE_MOVE);
}

export function saveSafeMove(storage: ChoiceStorage | null, percent: SafeMovePercent): void {
  writeChoice(storage, SAFE_MOVE_STORAGE_KEY, () => String(percent));
}
