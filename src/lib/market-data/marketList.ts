import { keepLastKnown, loadLastKnown } from "../lastKnown";
import { marketListSchema, type MarketInfo } from "../sim-api/schema";
import type { KeyValueStore } from "../wallet/index";
import { isServiceUnreachable } from "./client";
import { loadWithRetry } from "./retry";
import type { MarketDataStore } from "./store";

const MARKETS_NAME = "markets";

/**
 * The market settings worth keeping: what a session needs to bind against
 * (ids, ticks, lots, leverage). Everything that was only true at one moment
 * is dropped, so a kept copy can never show an old price as a current one.
 */
export function settingsOnly(markets: MarketInfo[]): MarketInfo[] {
  return markets.map((market) => ({
    ...market,
    session: undefined,
    markPrice: null,
    markPriceUpdatedAtMs: null,
    change24hPercent: null,
    volume24h: "0",
    openInterest: null,
  }));
}

interface MarketListOptions {
  store: MarketDataStore;
  simUrl: string;
  storage: KeyValueStore;
  fetchMarkets: (simUrl: string) => Promise<MarketInfo[]>;
  isCancelled: () => boolean;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Asks for the market list until it arrives. The first time the service
 * cannot be reached or is busy, the last list this browser kept (if any) goes
 * into the store, so trading can start; a refusal or a malformed answer is
 * never covered over. The live list replaces it the moment it answers, and
 * is kept in its place.
 */
export async function loadMarketList({
  store,
  simUrl,
  storage,
  fetchMarkets,
  isCancelled,
  sleep,
}: MarketListOptions): Promise<void> {
  let triedKept = false;
  const markets = await loadWithRetry(() => fetchMarkets(simUrl), {
    isCancelled,
    sleep,
    onFailure: (error) => {
      if (!isServiceUnreachable(error)) store.dropKeptMarkets();
      else if (!triedKept) {
        triedKept = true;
        const kept = loadLastKnown(storage, MARKETS_NAME, simUrl, marketListSchema);
        if (kept && kept.length > 0 && store.getState().markets.length === 0) {
          store.setMarketsFromKept(kept);
          return;
        }
      }
      store.setMarketsUnreachable(true);
    },
  });
  if (!markets || isCancelled()) return;
  showLiveList(store, storage, simUrl, markets);
}

function showLiveList(
  store: MarketDataStore,
  storage: KeyValueStore,
  simUrl: string,
  markets: MarketInfo[],
): void {
  keepLastKnown(storage, MARKETS_NAME, simUrl, settingsOnly(markets));
  store.setMarkets(markets);
}

/** The market list is asked for again at least this often, whatever it says. */
export const MARKET_LIST_REFRESH_MS = 5 * 60_000;
/** A session change the list announces is followed by a fresh list this long after it, plus up to `CHANGE_JITTER_MS` more, so tabs opened together do not all ask in the same second. */
const AFTER_CHANGE_MS = 1_000;
const CHANGE_JITTER_MS = 10_000;

/** How long until the list is asked for again: a few seconds after the next session change a listed market announces, or five minutes, whichever comes first. */
function refreshDelayMs(markets: readonly MarketInfo[], now: number, random: () => number): number {
  const afterChange = AFTER_CHANGE_MS + Math.floor(random() * CHANGE_JITTER_MS);
  let delay = MARKET_LIST_REFRESH_MS;
  for (const market of markets) {
    const changeAt = market.session?.nextChangeAtMs;
    if (changeAt === null || changeAt === undefined || changeAt <= now) continue;
    delay = Math.min(delay, changeAt - now + afterChange);
  }
  return delay;
}

/**
 * Loads the market list (`loadMarketList`), then keeps it fresh until
 * stopped. A listed session is read past one change only (`sessionAt`), so
 * the list is asked for again a few seconds after each change it announces,
 * and every five minutes. A failed ask leaves the list on screen as it was.
 * Returns the function that stops it.
 */
export function followMarketList({
  random = Math.random,
  onRefreshed,
  ...options
}: Omit<MarketListOptions, "isCancelled" | "sleep"> & {
  /** Called each time a fresh list has replaced the one on screen. */
  onRefreshed?: () => void;
  random?: () => number;
}): () => void {
  const { store, simUrl, storage, fetchMarkets } = options;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const askAgainLater = () => {
    timer = setTimeout(refresh, refreshDelayMs(store.getState().markets, Date.now(), random));
  };
  const refresh = async () => {
    try {
      const markets = await fetchMarkets(simUrl);
      if (stopped) return;
      showLiveList(store, storage, simUrl, markets);
      onRefreshed?.();
    } catch {
      // The list on screen stays; the next ask is at most five minutes away.
    }
    if (!stopped) askAgainLater();
  };
  void loadMarketList({ ...options, isCancelled: () => stopped }).then(() => {
    if (!stopped) askAgainLater();
  });
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
