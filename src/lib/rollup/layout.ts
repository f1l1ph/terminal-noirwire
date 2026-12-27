import { LAYOUT_WORD } from "./sdkNext";

/**
 * Which layout the exchange account says trading runs on: the current one,
 * the next one, moving between them (frozen while its data is copied), or a
 * word this build does not know, or could not read. Unknown is never turned
 * into a guess: the terminal then trades as it always has.
 */
export type ExchangeLayout = "current" | "next" | "moving" | "unknown";

export function layoutOfWord(word: number | null | undefined): ExchangeLayout {
  if (word === LAYOUT_WORD.current) return "current";
  if (word === LAYOUT_WORD.next) return "next";
  if (word === LAYOUT_WORD.moving) return "moving";
  return "unknown";
}

/** The layout a session's calls were built for: the next one when it holds the next layout's half. */
export function layoutOfSession(session: { next?: unknown }): "current" | "next" {
  return session.next ? "next" : "current";
}

/** How long one read of the layout is trusted before the next send reads it again. */
export const LAYOUT_FRESH_MS = 15_000;

/** The one line a panel shows beside the controls the upgrade turns off. */
export const MOVING_PAUSED = "Trading is paused for an upgrade, and nothing is sent until it ends.";

export const MOVING_NOTICE = `${MOVING_PAUSED} Take profits and stop losses already set do not carry over, so set them again once trading reopens.`;

export const MOVING_REASON =
  "Trading is paused for an upgrade, so this was not sent. Try again once it ends. Nothing was sent.";

export const LAYOUT_CHANGED_REASON =
  "The exchange has just finished an upgrade, so this was not sent. Try again in a moment. Nothing was sent.";

export interface LayoutWatch {
  /** The last layout read, unknown before the first. */
  layout(): ExchangeLayout;
  /** The layout, read again when the last read is older than `LAYOUT_FRESH_MS`. */
  fresh(): Promise<ExchangeLayout>;
  /** The layout, read again now. */
  refresh(): Promise<ExchangeLayout>;
}

/**
 * Keeps the layout `read` returns (the exchange account's layout word) for
 * `freshMs`. Callers that ask at once share one read, and a read that fails
 * gives unknown.
 */
export function watchLayout(
  read: () => Promise<number | null>,
  now: () => number = Date.now,
  freshMs: number = LAYOUT_FRESH_MS,
): LayoutWatch {
  let known: { layout: ExchangeLayout; atMs: number } | null = null;
  let reading: Promise<ExchangeLayout> | null = null;

  const refresh = (): Promise<ExchangeLayout> => {
    reading ??= read()
      .then(layoutOfWord, (): ExchangeLayout => "unknown")
      .then((layout) => {
        known = { layout, atMs: now() };
        reading = null;
        return layout;
      });
    return reading;
  };

  return {
    layout: () => known?.layout ?? "unknown",
    fresh: () =>
      known && now() - known.atMs < freshMs ? Promise.resolve(known.layout) : refresh(),
    refresh,
  };
}
