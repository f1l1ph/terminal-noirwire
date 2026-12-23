/**
 * Reference price history for the chart's backdrop: public candles from
 * Coinbase Exchange, for the markets that have a product there. Only the
 * terminal's server route contacts it (so a visitor's address and timing
 * never reach a third party); the page reads the route. It is outside data,
 * so it is only ever drawn as a labelled reference and every row is
 * validated at both hops; one malformed row rejects the whole response.
 */

const REFERENCE_ORIGIN = "https://api.exchange.coinbase.com";

/** The product the route asks for when no market is named. */
export const DEFAULT_REFERENCE_PRODUCT = "SOL-USD";

/**
 * The Coinbase product each market's chart is backed by. A market not listed
 * here has no reference: its chart shows the venue's own candles only, never
 * another asset's history.
 */
const REFERENCE_PRODUCTS: Readonly<Record<string, string>> = {
  "NSOL-PERP": "SOL-USD",
  "NSOL-NUSD": "SOL-USD",
  "NBTC-PERP": "BTC-USD",
  "NETH-PERP": "ETH-USD",
};

/** The market's reference product, read from the table's own entries only (an id such as "constructor" is no market). */
export function referenceProductOf(marketId: string | undefined): string | null {
  if (marketId === undefined || !Object.hasOwn(REFERENCE_PRODUCTS, marketId)) return null;
  return REFERENCE_PRODUCTS[marketId];
}

/** The pair as a trader reads it: SOL-USD is SOL/USD. */
export function referencePair(product: string): string {
  return product.replace("-", "/");
}

export function referenceLabel(product: string): string {
  return `${referencePair(product)} reference price, Coinbase`;
}

/** A refreshed range is not fetched again within this window. */
export const REFERENCE_REFRESH_MS = 60_000;

export type HistoryRange = "1H" | "1D" | "1W" | "1M";
export const HISTORY_RANGES: HistoryRange[] = ["1H", "1D", "1W", "1M"];

interface RangeSpec {
  /** Candle size in seconds; one of the sizes the source accepts. */
  granularitySec: number;
  spanSec: number;
}

/** Each range stays under the source's 300-candle limit per request. */
export const RANGE_SPECS: Record<HistoryRange, RangeSpec> = {
  "1H": { granularitySec: 60, spanSec: 3_600 },
  "1D": { granularitySec: 300, spanSec: 86_400 },
  "1W": { granularitySec: 3_600, spanSec: 604_800 },
  "1M": { granularitySec: 21_600, spanSec: 2_592_000 },
};

export interface ReferenceCandle {
  /** Candle start, seconds since the epoch. */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

const MAX_CANDLES = 300;
const MAX_PRICE = 1_000_000;

export function referenceHistoryUrl(
  range: HistoryRange,
  nowMs: number,
  product: string = DEFAULT_REFERENCE_PRODUCT,
): string {
  const { spanSec, granularitySec } = RANGE_SPECS[range];
  const end = new Date(Math.floor(nowMs / 1000) * 1000);
  const start = new Date(end.getTime() - spanSec * 1000);
  const query = new URLSearchParams({
    granularity: String(granularitySec),
    start: start.toISOString(),
    end: end.toISOString(),
  });
  return `${REFERENCE_ORIGIN}/products/${product}/candles?${query.toString()}`;
}

function isPrice(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value < MAX_PRICE;
}

/** The candle if its four prices are real and agree with each other (low is the lowest, high the highest), else null. */
function consistentCandle(
  time: number,
  open: unknown,
  high: unknown,
  low: unknown,
  close: unknown,
): ReferenceCandle | null {
  if (!isPrice(low) || !isPrice(high) || !isPrice(open) || !isPrice(close)) return null;
  if (low > high || open < low || open > high || close < low || close > high) return null;
  return { time, open, high, low, close };
}

/**
 * Whether a candle start (seconds) lies in the requested window: not after
 * now plus one candle, not before the range's start minus one candle.
 */
function isTimeInWindow(time: unknown, range: HistoryRange, nowMs: number): time is number {
  if (typeof time !== "number" || !Number.isSafeInteger(time) || time <= 0) return false;
  const { granularitySec, spanSec } = RANGE_SPECS[range];
  const nowSec = Math.floor(nowMs / 1000);
  return time <= nowSec + granularitySec && time >= nowSec - spanSec - granularitySec;
}

/**
 * The source answers newest first with rows of [time, low, high, open,
 * close, volume]. Returns ascending candles, or null if the body is not
 * exactly that shape, has fewer than two candles, or has a candle outside
 * the window `range` asks for at `nowMs`.
 */
export function parseReferenceCandles(
  body: unknown,
  range: HistoryRange,
  nowMs: number,
): ReferenceCandle[] | null {
  if (!Array.isArray(body) || body.length < 2 || body.length > MAX_CANDLES) return null;
  const byTime = new Map<number, ReferenceCandle>();
  for (const row of body) {
    if (!Array.isArray(row) || row.length < 6) return null;
    const [time, low, high, open, close, volume] = row as unknown[];
    if (!isTimeInWindow(time, range, nowMs)) return null;
    const candle = consistentCandle(time, open, high, low, close);
    if (!candle) return null;
    if (typeof volume !== "number" || !Number.isFinite(volume) || volume < 0) return null;
    byTime.set(time, candle);
  }
  const candles = [...byTime.values()].sort((a, b) => a.time - b.time);
  return candles.length >= 2 ? candles : null;
}

/** The terminal's own server route; browsers never contact the price source themselves. */
const REFERENCE_PROXY_PATH = "/api/reference-history";

export function isHistoryRange(value: unknown): value is HistoryRange {
  return typeof value === "string" && (HISTORY_RANGES as string[]).includes(value);
}

/**
 * The server route's answer, `{ candles: [{ time, open, high, low, close }] }`,
 * checked as strictly as the source's own rows: it is still outside data to
 * the page. Returns ascending candles, or null on any deviation, including a
 * candle outside the window `range` asks for at `nowMs`.
 */
export function parseProxyCandles(
  body: unknown,
  range: HistoryRange,
  nowMs: number,
): ReferenceCandle[] | null {
  if (typeof body !== "object" || body === null) return null;
  const rows = (body as { candles?: unknown }).candles;
  if (!Array.isArray(rows) || rows.length < 2 || rows.length > MAX_CANDLES) return null;
  const candles: ReferenceCandle[] = [];
  for (const row of rows) {
    if (typeof row !== "object" || row === null) return null;
    const { time, open, high, low, close } = row as Record<string, unknown>;
    if (!isTimeInWindow(time, range, nowMs)) return null;
    const candle = consistentCandle(time, open, high, low, close);
    if (!candle) return null;
    if (candles.length > 0 && time <= candles[candles.length - 1].time) return null;
    candles.push(candle);
  }
  return candles;
}

/** The route's query: the range, and the market whose reference to read when one is named. */
function proxyQuery(range: HistoryRange, marketId: string | undefined): string {
  return marketId === undefined
    ? `range=${range}`
    : `range=${range}&market=${encodeURIComponent(marketId)}`;
}

export async function fetchReferenceHistory(
  range: HistoryRange,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
  nowMs: number = Date.now(),
  marketId?: string,
): Promise<ReferenceCandle[]> {
  const response = await fetchImpl(`${REFERENCE_PROXY_PATH}?${proxyQuery(range, marketId)}`, {
    signal,
    credentials: "omit",
  });
  if (!response.ok) throw new Error(`reference history ${response.status}`);
  const candles = parseProxyCandles(await response.json(), range, nowMs);
  if (!candles) throw new Error("reference history malformed");
  return candles;
}

/** The price at the start of the range: the first candle's open, within one candle of the range's span ago. */
export function rangeStartPrice(candles: ReferenceCandle[]): number | null {
  return candles[0]?.open ?? null;
}

/** The lowest low and highest high across the candles; null when there are none. */
export function priceRange(candles: ReferenceCandle[]): { low: number; high: number } | null {
  if (candles.length === 0) return null;
  return {
    low: Math.min(...candles.map((candle) => candle.low)),
    high: Math.max(...candles.map((candle) => candle.high)),
  };
}

/** Percent change from `from` to `to`; null when either is unusable. */
export function changePercent(from: number | null, to: number): number | null {
  if (from === null || !Number.isFinite(from) || from <= 0 || !Number.isFinite(to)) return null;
  return ((to - from) / from) * 100;
}
