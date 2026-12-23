"use client";

import { useEffect, useState } from "react";
import {
  fetchReferenceHistory,
  referenceProductOf,
  REFERENCE_REFRESH_MS,
  type HistoryRange,
  type ReferenceCandle,
} from "./reference-history";

interface CacheEntry {
  candles: ReferenceCandle[];
  fetchedAt: number;
}

/** One entry per reference product and range, shared by every component (and every market) that reads it. */
const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<CacheEntry>>();

/** Slightly under the refresh period, so a timer tick one second early still refreshes. */
const FRESH_FOR_MS = REFERENCE_REFRESH_MS - 5_000;

function cacheKey(product: string, range: HistoryRange): string {
  return `${product} ${range}`;
}

/** Not tied to any one component's abort signal: the request is shared by every reader of the key. */
function loadRange(key: string, range: HistoryRange, marketId: string): Promise<CacheEntry> {
  const cached = cache.get(key);
  if (cached && Date.now() - cached.fetchedAt < FRESH_FOR_MS) {
    return Promise.resolve(cached);
  }
  const pending = inFlight.get(key);
  if (pending) return pending;
  const request = fetchReferenceHistory(range, undefined, fetch, Date.now(), marketId).then(
    (candles) => {
      const entry = { candles, fetchedAt: Date.now() };
      cache.set(key, entry);
      return entry;
    },
  );
  inFlight.set(key, request);
  const clear = () => inFlight.delete(key);
  request.then(clear, clear);
  return request;
}

export interface ReferenceHistoryState {
  /** The reference product backing this market (`"SOL-USD"`), or null when it has none. */
  product: string | null;
  /** The last good series for this range, kept while a refresh fails. Empty when none was ever loaded, and always for a market with no reference. */
  candles: ReferenceCandle[];
  status: "loading" | "ready" | "unavailable" | "none";
}

/**
 * The reference series for `marketId` over `range`, refreshed gently (at
 * most once a minute, and not while the tab is hidden). A market with no
 * reference product reads "none" and asks for nothing. A failed fetch never
 * produces a made-up line: it keeps the last good series if there is one,
 * otherwise reports "unavailable".
 */
export function useReferenceHistory(
  range: HistoryRange,
  marketId: string | undefined,
): ReferenceHistoryState {
  const product = referenceProductOf(marketId);
  const key = product === null ? null : cacheKey(product, range);
  const [state, setState] = useState<{ key: string | null; value: ReferenceHistoryState }>({
    key,
    value: { product, candles: [], status: "loading" },
  });

  useEffect(() => {
    if (key === null || marketId === undefined) return;
    let cancelled = false;

    const refresh = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      loadRange(key, range, marketId).then(
        (entry) => {
          if (!cancelled) {
            setState({ key, value: { product, candles: entry.candles, status: "ready" } });
          }
        },
        () => {
          if (cancelled) return;
          const last = cache.get(key);
          setState({
            key,
            value: last
              ? { product, candles: last.candles, status: "ready" }
              : { product, candles: [], status: "unavailable" },
          });
        },
      );
    };

    refresh();
    const timer = setInterval(refresh, REFERENCE_REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [key, range, marketId, product]);

  if (product === null) return { product, candles: [], status: "none" };
  return state.key === key ? state.value : { product, candles: [], status: "loading" };
}
