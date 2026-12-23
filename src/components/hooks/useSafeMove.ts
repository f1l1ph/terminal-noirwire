"use client";

import { useSyncExternalStore } from "react";
import { createPersistedStore, sessionBrowserStorage } from "@/lib/layout/persistedStore";
import {
  DEFAULT_SAFE_MOVE,
  loadSafeMove,
  saveSafeMove,
  type SafeMovePercent,
} from "@/lib/layout/safeMove";

const store = createPersistedStore({
  load: loadSafeMove,
  save: saveSafeMove,
  fallback: DEFAULT_SAFE_MOVE,
  storage: sessionBrowserStorage,
});

/** The move every position's "Reduce to survive" action is sized for, shared by every card, kept for this browser session. */
export function useSafeMove(): [SafeMovePercent, (percent: SafeMovePercent) => void] {
  const percent = useSyncExternalStore(store.subscribe, store.read, store.serverSnapshot);
  return [percent, store.write];
}
