"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { syncUntilDone } from "@/lib/trading/fillSync";
import { userMessageLine } from "@/lib/userMessage";
import { browserLocalStorage } from "@/lib/wallet/index";
import type { ExchangeLayout } from "@/lib/rollup/layout";
import {
  clearLocalTrigger,
  exitsAfterUpgrade,
  loadTriggerBook,
  setLocalTrigger,
  splitTriggerBook,
  type LocalTrigger,
  type LocalTriggerBook,
  type LocalTriggers,
} from "@/lib/trading/triggerStore";
import { filledExitLines, listedLocal, listedStatuses } from "@/lib/trading/listedExits";
import type { OwnFillRecord } from "@/lib/trading/tags";
import { describePartialFailure, positionIsLong, TRIGGER_NAME } from "@/lib/trading/triggers";
import type {
  FilledExit,
  ListedExits,
  Position,
  TriggerKind,
  TriggerRequest,
  TriggerResult,
  TriggerStatuses,
} from "@/lib/trading/types";

/** One thing the editor asks for: set a trigger (with what this page shows of it until the exchange lists it) or remove one. */
export type TriggerStep =
  | { op: "set"; request: TriggerRequest; remember: Omit<LocalTrigger, "setAtMs"> }
  | { op: "cancel"; kind: TriggerKind };

export interface TriggerApplyResult {
  /** What went through, one plain line each. */
  done: string[];
  /** Why it stopped, when it did; whatever follows it was not sent. */
  failure: string | null;
}

export interface TriggerNoticeState {
  market: string;
  lines: string[];
  failure: string | null;
}

/** Everything the positions list needs to show and change take profit and stop loss; null in the dock when they are not available. */
export interface PositionTriggerControls {
  statusesFor(market: string): TriggerStatuses | null;
  localFor(market: string): LocalTriggers;
  /** Where the exchange lists every exit to its owner: this market's exits as last listed, null before the first list. */
  listedFor?(market: string): ListedExits | null;
  /** The exits the upgrade dropped that this terminal still knew of; each shows as not set. */
  clearedFor(market: string): TriggerKind[];
  /** Lets go of the remembered prices of this market's cleared exits, once they have been shown. */
  forgetCleared(market: string): void;
  apply(market: string, steps: TriggerStep[]): Promise<TriggerApplyResult>;
  /**
   * Ask the exchange for the status of this market's triggers: once per
   * position size and side, and again when `force` is set (the editor opening).
   * A failed sync is tried again by the next call, never in a loop.
   */
  refresh(market: string, positionSize: string, force?: boolean): void;
  notice: TriggerNoticeState | null;
  /** Shows how a change that was made elsewhere came out, in the same notice. */
  announce(market: string, lines: string[], failure: string | null): void;
  dismissNotice(): void;
  /** Why changes are off right now, or null. While set, an unread trigger status stays unread. */
  blocked: string | null;
}

interface Source {
  owner: string | null;
  live: boolean;
  accountLoaded: boolean;
  positions: Record<string, Position>;
  statuses: Record<string, TriggerStatuses> | undefined;
  /** Each position's exits as the exchange last listed them, where it lists them (the next layout). */
  exits: Record<string, ListedExits> | undefined;
  /** The exits seen to fill, oldest first: each new one is shown in the notice once. */
  filled?: readonly FilledExit[];
  /** This trader's fills as the fills feed has them, for the price an exit filled at. */
  fills?: readonly OwnFillRecord[];
  /** Why changes are off right now (trading is open in another tab), or null. */
  blocked: string | null;
  /** The exchange's layout as last read: an upgrade drops every exit, and the next layout lists them. */
  layout: ExchangeLayout;
  setTrigger: (market: string, request: TriggerRequest) => Promise<TriggerResult>;
  cancelTrigger: (market: string, kind: TriggerKind) => Promise<TriggerResult>;
  syncMarket: (market: string) => Promise<boolean>;
}

const NO_STATUSES: Record<string, TriggerStatuses> = {};
const NO_BOOK: LocalTriggerBook = {};
const NO_LOCAL: LocalTriggers = {};

async function settled(result: TriggerResult): Promise<TriggerResult> {
  return result.kind === "pending" ? settled(await result.pending.settled) : result;
}

/** `book` with `market`'s entry of `kind` set to `entry`, or taken out when it is null. */
function withEntry(
  book: LocalTriggerBook,
  market: string,
  kind: TriggerKind,
  entry: LocalTrigger | null,
): LocalTriggerBook {
  const rest: LocalTriggers = { ...book[market] };
  if (entry) rest[kind] = entry;
  else delete rest[kind];
  return { ...book, [market]: rest };
}

function describeStep(step: TriggerStep, priceText: string | null): string {
  if (step.op === "cancel") return `${TRIGGER_NAME[step.kind]} removed.`;
  return `${TRIGGER_NAME[step.request.kind]} set at ${priceText ?? step.request.price}.`;
}

export function usePositionTriggers(source: Source): PositionTriggerControls | null {
  const { owner, live, accountLoaded, positions, statuses, exits, blocked, layout } = source;
  const { setTrigger, cancelTrigger, syncMarket } = source;
  const fromChain = layout === "next";
  const [book, setBook] = useState<{
    owner: string | null;
    live: boolean;
    entries: LocalTriggerBook;
  }>({ owner: null, live: false, entries: {} });
  const [pending, setPending] = useState<{ owner: string | null; entries: LocalTriggerBook }>({
    owner: null,
    entries: {},
  });
  const [notice, setNotice] = useState<TriggerNoticeState | null>(null);
  const [shownFills, setShownFills] = useState<{
    owner: string | null;
    ids: ReadonlySet<string>;
  }>({ owner: null, ids: new Set() });
  const synced = useRef(new Map<string, string>());
  const syncing = useRef(new Map<string, () => void>());

  const unseenFills = (source.filled ?? []).filter(
    (filled) => shownFills.owner !== owner || !shownFills.ids.has(filled.id),
  );
  if (unseenFills.length > 0) {
    const earlier = shownFills.owner === owner ? [...shownFills.ids] : [];
    setShownFills({ owner, ids: new Set([...earlier, ...unseenFills.map((filled) => filled.id)]) });
    const latest = unseenFills[unseenFills.length - 1];
    setNotice({
      market: latest.market,
      lines: filledExitLines(latest, source.fills ?? []),
      failure: null,
    });
  }

  if (book.owner !== owner || book.live !== live) {
    setBook({
      owner,
      live,
      entries: owner && live ? loadTriggerBook(browserLocalStorage(), owner) : {},
    });
  }

  const stateStatuses = statuses ?? NO_STATUSES;
  const entries = book.owner === owner && book.live === live ? book.entries : NO_BOOK;
  const { standing, forgotten } = useMemo(
    () =>
      accountLoaded
        ? splitTriggerBook(entries, positions, stateStatuses)
        : { standing: entries, forgotten: [] },
    [accountLoaded, entries, positions, stateStatuses],
  );
  useEffect(() => {
    if (!owner) return;
    const storage = browserLocalStorage();
    for (const { market, kinds } of forgotten) {
      for (const kind of kinds) clearLocalTrigger(storage, owner, market, kind);
    }
  }, [owner, forgotten]);

  useEffect(() => {
    const running = syncing.current;
    synced.current = new Map();
    return () => {
      for (const stop of running.values()) stop();
      running.clear();
    };
  }, [owner]);

  const refresh = useCallback(
    (market: string, positionSize: string, force = false) => {
      if (blocked || syncing.current.has(market)) return;
      if (!force && synced.current.get(market) === positionSize) return;
      synced.current.set(market, positionSize);
      syncing.current.set(
        market,
        syncUntilDone(
          () => syncMarket(market),
          () => syncing.current.delete(market),
        ),
      );
    },
    [syncMarket, blocked],
  );

  const apply = useCallback(
    async (market: string, steps: TriggerStep[]): Promise<TriggerApplyResult> => {
      if (!owner) return { done: [], failure: "No wallet is connected. Nothing was changed." };
      if (blocked) return { done: [], failure: blocked };
      const storage = browserLocalStorage();
      const done: string[] = [];
      const warnings: string[] = [];
      let failure: string | null = null;
      let failedStep: TriggerStep | null = null;
      for (const step of steps) {
        let result: TriggerResult;
        const sentAtMs = Date.now();
        try {
          result = await settled(
            step.op === "set"
              ? await setTrigger(market, step.request)
              : await cancelTrigger(market, step.kind),
          );
        } catch (error) {
          failure = userMessageLine(error, { nothingSent: true });
          failedStep = step;
          break;
        }
        if (result.kind === "refused") {
          failure = result.reason;
          failedStep = step;
          break;
        }
        if (fromChain) {
          const shown = step.op === "set" ? { ...step.remember, setAtMs: sentAtMs, layout } : null;
          const kind = step.op === "set" ? step.request.kind : step.kind;
          setPending((prev) => ({
            owner,
            entries: withEntry(prev.owner === owner ? prev.entries : {}, market, kind, shown),
          }));
        } else {
          const next =
            step.op === "set"
              ? setLocalTrigger(storage, owner, market, step.request.kind, {
                  ...step.remember,
                  setAtMs: sentAtMs,
                  layout,
                })
              : clearLocalTrigger(storage, owner, market, step.kind);
          setBook({ owner, live, entries: next });
        }
        done.push(describeStep(step, step.op === "set" ? step.remember.price : null));
        if (result.kind === "ok" && result.warning) warnings.push(result.warning);
      }
      if (failure !== null && failedStep !== null && done.length > 0) {
        failure = describePartialFailure(
          {
            op: failedStep.op,
            kind: failedStep.op === "set" ? failedStep.request.kind : failedStep.kind,
          },
          failure,
        );
        refresh(market, positions[market]?.size ?? "", true);
      }
      // A warning means the step went through, so the editor closes, and the
      // notice it leaves behind says what still needs the trader's hand.
      const problems = [...warnings, ...(failure === null ? [] : [failure])];
      setNotice({ market, lines: done, failure: problems.length > 0 ? problems.join(" ") : null });
      return { done, failure };
    },
    [owner, live, blocked, layout, fromChain, setTrigger, cancelTrigger, refresh, positions],
  );

  const upgraded = useCallback(
    (market: string, local: LocalTriggers) =>
      exitsAfterUpgrade(local, stateStatuses[market] ?? null, layout),
    [stateStatuses, layout],
  );
  const pendingEntries = pending.owner === owner ? pending.entries : NO_BOOK;
  const listedFor = useCallback(
    (market: string): ListedExits | null => exits?.[market] ?? null,
    [exits],
  );
  const statusesFor = useCallback(
    (market: string): TriggerStatuses | null => {
      if (!fromChain) return upgraded(market, entries[market] ?? NO_LOCAL).statuses;
      const listed = listedFor(market);
      return listed && listedStatuses(listed);
    },
    [fromChain, upgraded, entries, listedFor],
  );
  const localFor = useCallback(
    (market: string): LocalTriggers => {
      if (!fromChain) return upgraded(market, standing[market] ?? NO_LOCAL).local;
      const size = positions[market]?.size ?? "0";
      return listedLocal(
        listedFor(market),
        pendingEntries[market] ?? NO_LOCAL,
        positionIsLong(size),
        size.replace(/^-/, ""),
      );
    },
    [fromChain, upgraded, standing, listedFor, pendingEntries, positions],
  );
  const clearedFor = useCallback(
    (market: string): TriggerKind[] =>
      fromChain
        ? exitsAfterUpgrade(entries[market] ?? NO_LOCAL, null, layout).cleared
        : upgraded(market, entries[market] ?? NO_LOCAL).cleared,
    [fromChain, upgraded, entries, layout],
  );
  const forgetCleared = useCallback(
    (market: string) => {
      if (!owner) return;
      const storage = browserLocalStorage();
      const stored = loadTriggerBook(storage, owner)[market] ?? NO_LOCAL;
      for (const kind of clearedFor(market)) {
        if (stored[kind]) clearLocalTrigger(storage, owner, market, kind);
      }
    },
    [owner, clearedFor],
  );
  const dismissNotice = useCallback(() => setNotice(null), []);
  const announce = useCallback(
    (market: string, lines: string[], failure: string | null) =>
      setNotice({ market, lines, failure }),
    [],
  );

  if (!live) return null;
  return {
    statusesFor,
    localFor,
    ...(fromChain ? { listedFor } : {}),
    clearedFor,
    forgetCleared,
    apply,
    refresh,
    notice,
    announce,
    dismissNotice,
    blocked,
  };
}
