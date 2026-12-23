import { afterEach, describe, expect, it, vi } from "vitest";
import { MarketDataRequestError } from "@/lib/market-data/client";
import { followMarketList } from "@/lib/market-data/marketList";
import { sessionAt } from "@/lib/market-data/session";
import { MarketDataStore } from "@/lib/market-data/store";
import type { MarketInfo, MarketSession } from "@/lib/market-data/types";
import { marketOrdersBlock } from "@/lib/trading/sizing";
import { memoryStore } from "./support/rollupFixtures";

const SIM = "https://sim.example";
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
/** Thursday 24 December 2026 at the close, the Sunday evening reopen after it, and the next close. */
const THURSDAY_CLOSE = Date.UTC(2026, 11, 24, 21);
const SUNDAY_REOPEN = Date.UTC(2026, 11, 27, 23);
const MONDAY_CLOSE = Date.UTC(2026, 11, 28, 21);

const GME: MarketInfo = {
  id: "NGME-PERP",
  kind: "perp",
  base: "GMEx",
  quote: "nUSD",
  tickSize: "0.002000",
  lotSize: "0.000500",
  maxLeverage: 5,
  markPrice: null,
  markPriceUpdatedAtMs: null,
  change24hPercent: null,
  volume24h: "0",
  openInterest: null,
  group: "stock",
};

/** The venue's own session for the market at `now`: open until Thursday's close, closed over the weekend, open from Sunday evening. */
function venueSession(now: number): MarketSession {
  if (now < THURSDAY_CLOSE) return { open: true, nextChangeAtMs: THURSDAY_CLOSE };
  if (now < SUNDAY_REOPEN) return { open: false, nextChangeAtMs: SUNDAY_REOPEN };
  return { open: true, nextChangeAtMs: MONDAY_CLOSE };
}

/** A fake of the venue's market list that answers from the (fake) clock, and records when it was asked. */
function fakeVenue(session: (now: number) => MarketSession | undefined = venueSession) {
  const asked: number[] = [];
  let down = false;
  const fetchMarkets = async (): Promise<MarketInfo[]> => {
    asked.push(Date.now());
    if (down) throw new MarketDataRequestError("down", `${SIM}/v1/markets`);
    return [{ ...GME, session: session(Date.now()) }];
  };
  return {
    asked,
    fetchMarkets,
    goDown: () => {
      down = true;
    },
  };
}

function openTab(venue: ReturnType<typeof fakeVenue>, random = () => 0.5) {
  const store = new MarketDataStore();
  const refreshed = vi.fn();
  const stop = followMarketList({
    store,
    simUrl: SIM,
    storage: memoryStore(),
    fetchMarkets: venue.fetchMarkets,
    random,
    onRefreshed: refreshed,
  });
  const market = () => store.getState().markets[0];
  const ordersBlock = () =>
    marketOrdersBlock({
      viewOnly: false,
      session: sessionAt(market(), Date.now()),
      now: Date.now(),
    });
  return { store, stop, market, ordersBlock, refreshed };
}

async function waitUntil(at: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(at - Date.now());
}

afterEach(() => vi.useRealTimers());

describe("the market list in a tab left open", () => {
  it("a tab open across the Thursday close takes orders again at the Sunday reopen", async () => {
    vi.useFakeTimers({ now: THURSDAY_CLOSE - 2 * HOUR });
    const tab = openTab(fakeVenue());
    await vi.advanceTimersByTimeAsync(0);
    expect(tab.ordersBlock()).toBeNull();

    await waitUntil(THURSDAY_CLOSE + HOUR);
    expect(tab.ordersBlock()).not.toBeNull();

    await waitUntil(SUNDAY_REOPEN);
    expect(tab.ordersBlock()).toBeNull();
    await waitUntil(SUNDAY_REOPEN + MINUTE);
    expect(tab.market().session).toEqual({ open: true, nextChangeAtMs: MONDAY_CLOSE });
    tab.stop();
  });

  it("asks again a few seconds after a listed change, at a moment that differs between tabs", async () => {
    vi.useFakeTimers({ now: THURSDAY_CLOSE - 2 * MINUTE });
    const early = fakeVenue();
    const late = fakeVenue();
    const first = openTab(early, () => 0);
    const second = openTab(late, () => 0.999);
    await waitUntil(THURSDAY_CLOSE + 20 * SECOND);
    const firstAfterClose = (asked: number[]) => asked.find((at) => at > THURSDAY_CLOSE)!;
    expect(firstAfterClose(early.asked) - THURSDAY_CLOSE).toBeLessThanOrEqual(2 * SECOND);
    expect(firstAfterClose(late.asked) - THURSDAY_CLOSE).toBeGreaterThan(10 * SECOND);
    expect(firstAfterClose(late.asked) - THURSDAY_CLOSE).toBeLessThanOrEqual(12 * SECOND);
    first.stop();
    second.stop();
  });

  it("asks again every five minutes while no change is listed", async () => {
    vi.useFakeTimers({ now: THURSDAY_CLOSE - 10 * HOUR });
    const venue = fakeVenue(() => undefined);
    const tab = openTab(venue);
    await vi.advanceTimersByTimeAsync(15 * MINUTE);
    expect(venue.asked).toHaveLength(4);
    expect(tab.refreshed).toHaveBeenCalledTimes(3);
    tab.stop();
  });

  it("never reads a market as open while it has not heard back since the close", async () => {
    vi.useFakeTimers({ now: THURSDAY_CLOSE - 2 * HOUR });
    const venue = fakeVenue();
    const tab = openTab(venue);
    await vi.advanceTimersByTimeAsync(0);
    venue.goDown();
    await waitUntil(SUNDAY_REOPEN + HOUR);
    expect(tab.market().session).toEqual({ open: true, nextChangeAtMs: THURSDAY_CLOSE });
    expect(sessionAt(tab.market(), Date.now())).toEqual({ open: false, opensAtMs: null });
    expect(tab.ordersBlock()).not.toBeNull();
    expect(tab.store.getState().marketsUnreachable).toBe(false);
    tab.stop();
  });

  it("asks no more once stopped", async () => {
    vi.useFakeTimers({ now: THURSDAY_CLOSE - 10 * HOUR });
    const venue = fakeVenue();
    const tab = openTab(venue);
    await vi.advanceTimersByTimeAsync(0);
    tab.stop();
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(venue.asked).toHaveLength(1);
  });
});
