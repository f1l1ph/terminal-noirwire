import {
  candlesResponseSchema,
  curveResponseSchema,
  marketsResponseSchema,
  type CurveResponse,
  statsResponseSchema,
  tapeResponseSchema,
  type Candle,
  type CandleInterval,
  type MarketInfo,
  type PublicFill,
  type StatsResponse,
} from "@/lib/sim-api/schema";

export class MarketDataRequestError extends Error {
  constructor(
    message: string,
    public readonly url: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = "MarketDataRequestError";
  }
}

/** Whether a request failed because the service could not be reached or was busy (no answer, 5xx, 429), as opposed to refusing or answering something malformed. */
export function isServiceUnreachable(error: unknown): boolean {
  if (!(error instanceof MarketDataRequestError)) return false;
  const { status } = error;
  return status === undefined || status >= 500 || status === 429;
}

/** How long the service has to answer before it counts as unreachable. */
export const REQUEST_TIMEOUT_MS = 8_000;

async function getJson(baseUrl: string, path: string): Promise<unknown> {
  const url = `${baseUrl}${path}`;
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(url, { headers: { accept: "application/json" }, signal });
  } catch {
    throw new MarketDataRequestError(`Could not reach the simulation service at ${url}`, url);
  }
  if (!response.ok) {
    throw new MarketDataRequestError(`${url} answered ${response.status}`, url, response.status);
  }
  try {
    return await response.json();
  } catch (error) {
    if (signal.aborted) {
      throw new MarketDataRequestError(`Could not reach the simulation service at ${url}`, url);
    }
    throw error;
  }
}

export async function fetchMarkets(baseUrl: string): Promise<MarketInfo[]> {
  return marketsResponseSchema.parse(await getJson(baseUrl, "/v1/markets")).markets;
}

export async function fetchTape(
  baseUrl: string,
  market: string,
  limit = 100,
): Promise<PublicFill[]> {
  const path = `/v1/tape?market=${encodeURIComponent(market)}&limit=${limit}`;
  return tapeResponseSchema.parse(await getJson(baseUrl, path)).fills;
}

export async function fetchCandles(
  baseUrl: string,
  market: string,
  interval: CandleInterval,
  limit = 200,
): Promise<Candle[]> {
  const path = `/v1/candles?market=${encodeURIComponent(market)}&interval=${interval}&limit=${limit}`;
  return candlesResponseSchema.parse(await getJson(baseUrl, path)).candles;
}

/** 503: no curve published yet. 404: a service that publishes none. */
const NO_CURVE_STATUSES: ReadonlySet<number> = new Set([404, 503]);

/** The house maker's latest curve for one market, or null when the service has none to give. */
export async function fetchCurve(baseUrl: string, market: string): Promise<CurveResponse | null> {
  const path = `/v1/curve?market=${encodeURIComponent(market)}`;
  try {
    return curveResponseSchema.parse(await getJson(baseUrl, path));
  } catch (error) {
    if (
      error instanceof MarketDataRequestError &&
      error.status !== undefined &&
      NO_CURVE_STATUSES.has(error.status)
    ) {
      return null;
    }
    throw error;
  }
}

export async function fetchStats(baseUrl: string): Promise<StatsResponse> {
  return statsResponseSchema.parse(await getJson(baseUrl, "/v1/stats"));
}
