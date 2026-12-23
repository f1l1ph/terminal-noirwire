import { z } from "zod";

/**
 * The one source of truth for every shape sim-noirwire's API returns or
 * accepts, read from its own source (src/http/routes/*.ts, src/http/hub.ts,
 * src/http/serialize.ts, src/engine/types.ts) in that repository. Both
 * `src/lib/market-data`, `src/lib/trading`, and `e2e/fake-sim/server.mts`
 * import from here, so the deterministic test double and the real client
 * can never drift apart silently.
 *
 * Every price, size and balance is a plain decimal string, scaled from the
 * engine's internal fixed-point integers (never a float, never a raw
 * bigint). A trader's own 64-bit tag (assigned by the venue when it places
 * an order) is also a decimal string, never a client-generated value: see
 * docs/BUILD-NOTES.md, "How 'yours' is recognised."
 */

export const marketKindSchema = z.enum(["perp", "spot"]);
export type MarketKind = z.infer<typeof marketKindSchema>;

export const sideSchema = z.enum(["buy", "sell"]);
export type Side = z.infer<typeof sideSchema>;

/** The order types this terminal exposes. The venue also has `postOnly`; cut here (YAGNI, not asked for). */
export const orderTypeSchema = z.enum(["market", "limit"]);
export type OrderType = z.infer<typeof orderTypeSchema>;

export const orderStatusSchema = z.enum([
  "open",
  "filled",
  "partiallyFilled",
  "cancelled",
  "rejected",
]);
export type OrderStatus = z.infer<typeof orderStatusSchema>;

/** The headings a markets list groups by, in the order it shows them. */
export const MARKET_GROUPS = ["crypto", "stock", "index", "metal"] as const;
export type MarketGroup = (typeof MARKET_GROUPS)[number];

/**
 * Whether a market is inside its trading session, when that next flips
 * (null: never, or not known), and when it flips back after that: for an
 * open market, when it reopens after the coming close. A service that
 * predates `followingChangeAtMs` sends none.
 */
export const marketSessionSchema = z.object({
  open: z.boolean(),
  nextChangeAtMs: z.number().nullable(),
  followingChangeAtMs: z.number().nullable().optional(),
});
export type MarketSession = z.infer<typeof marketSessionSchema>;

/**
 * `group`, `name`, `priceDecimals`, `minOrderNotional` and `session` are
 * newer than the rest: a service that predates them sends none, and every
 * reader then does what it did without them. `group` stays a plain string so
 * a group this build does not know yet lists the market instead of refusing
 * the whole answer.
 */
export const marketInfoSchema = z.object({
  id: z.string(),
  kind: marketKindSchema,
  base: z.string(),
  quote: z.string(),
  tickSize: z.string(),
  lotSize: z.string(),
  maxLeverage: z.number().int().nonnegative(),
  markPrice: z.string().nullable(),
  markPriceUpdatedAtMs: z.number().nullable(),
  change24hPercent: z.number().nullable(),
  volume24h: z.string(),
  openInterest: z.string().nullable(),
  group: z.string().optional(),
  name: z.string().optional(),
  priceDecimals: z.number().int().min(0).max(18).optional(),
  minOrderNotional: z.string().optional(),
  session: marketSessionSchema.optional(),
});
export type MarketInfo = z.infer<typeof marketInfoSchema>;

/** A market listed twice is kept as it first appears; every reader keys markets by id. */
function firstOfEachId(markets: MarketInfo[]): MarketInfo[] {
  const seen = new Set<string>();
  return markets.filter((market) => !seen.has(market.id) && seen.add(market.id));
}

export const marketListSchema = z.array(marketInfoSchema).transform(firstOfEachId);

export const marketsResponseSchema = z.object({
  network: z.string(),
  simulated: z.boolean(),
  markets: marketListSchema,
});

export const publicFillSchema = z.object({
  market: z.string(),
  price: z.string(),
  size: z.string(),
  takerSide: sideSchema,
  takerTag: z.string(),
  makerTag: z.string(),
  timestampMs: z.number().int().nonnegative(),
  sequence: z.number().int().nonnegative().safe(),
});
export type PublicFill = z.infer<typeof publicFillSchema>;

/**
 * One malformed row drops out instead of failing the whole tape: each row is
 * checked on its own, and only the ones that pass are kept.
 */
const tapeRowsSchema = z.array(z.unknown()).transform((rows) =>
  rows.flatMap((row) => {
    const parsed = publicFillSchema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  }),
);

export const tapeResponseSchema = z.object({
  network: z.string(),
  simulated: z.boolean(),
  fills: tapeRowsSchema,
});

export const candleIntervalSchema = z.enum(["1m", "5m", "15m", "1h"]);
export type CandleInterval = z.infer<typeof candleIntervalSchema>;

export const candleSchema = z.object({
  startMs: z.number(),
  open: z.string(),
  high: z.string(),
  low: z.string(),
  close: z.string(),
  volume: z.string(),
});
export type Candle = z.infer<typeof candleSchema>;

export const candlesResponseSchema = z.object({
  network: z.string(),
  simulated: z.boolean(),
  candles: z.array(candleSchema),
});

export const latencyStatsSchema = z.object({
  medianMs: z.number(),
  p99Ms: z.number(),
  sampleSize: z.number().int().nonnegative(),
  measuredFrom: z.string(),
});

const activitySplitSchema = z.object({ user: z.number(), bot: z.number() });
const volumeSplitSchema = z.object({ user: z.string(), bot: z.string() });

export const statsResponseSchema = z.object({
  network: z.string(),
  orders: activitySplitSchema,
  fills: activitySplitSchema,
  volume: volumeSplitSchema,
  tradersTotal: z.number().int().nonnegative(),
  latency: latencyStatsSchema,
  updatedAtMs: z.number(),
});
export type StatsResponse = z.infer<typeof statsResponseSchema>;

export const healthResponseSchema = z.object({
  ok: z.boolean(),
  venue: z.string(),
  network: z.string(),
  /** Present only while the service is awake: whether its market maker has quotes up. */
  trading: z.object({ ready: z.boolean() }).optional(),
});

const wsActivitySchema = z.object({ orders: z.number(), fills: z.number(), volume: z.string() });

/** One price on the house market maker's curve and the size it stands behind there, in base units. */
export const curveLevelSchema = z.object({ price: z.string(), size: z.string() });

/**
 * The house maker's curve as serialize.ts `serializeCurve` writes it: bids
 * highest first, asks lowest first, either side possibly empty. `reason` says
 * why there are no levels (null while the curve is live); it stays a plain
 * string so a reason this build does not know yet still reads as no prices.
 */
const curveFields = {
  market: z.string(),
  sequence: z.number().int().nonnegative().safe(),
  referencePrice: z.string().nullable(),
  reason: z.string().nullable(),
  bids: z.array(curveLevelSchema),
  asks: z.array(curveLevelSchema),
};

/**
 * `GET /v1/curve?market=` (routes/curve.ts). `stale` is the service saying
 * the maker has not confirmed the curve within `maxAgeMs`. The route answers
 * 503 before any curve is published, and a service that publishes none has
 * no such route (404).
 */
export const curveResponseSchema = z.object({
  network: z.string(),
  simulated: z.boolean(),
  ...curveFields,
  stale: z.boolean(),
  maxAgeMs: z.number().int().positive(),
});
export type CurveResponse = z.infer<typeof curveResponseSchema>;

/** The websocket's `curve` message is pushed only when the levels or the reason change, and carries no `stale` or `maxAgeMs`. */
const wsCurveSchema = z.object({ type: z.literal("curve"), ...curveFields });
export type WireCurve = Omit<z.infer<typeof wsCurveSchema>, "type">;

/** The websocket's `stats` message carries no `network` field; see hub.ts's `serializeStats`. */
const wsStatsSchema = z.object({
  user: wsActivitySchema,
  bot: wsActivitySchema,
  tradersTotal: z.number().int().nonnegative(),
  latency: latencyStatsSchema,
  updatedAtMs: z.number(),
});

export const wsMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("price"),
    market: z.string(),
    price: z.string(),
    publishedAtMs: z.number(),
  }),
  z.object({
    type: z.literal("fill"),
    market: z.string(),
    price: z.string(),
    size: z.string(),
    takerSide: sideSchema,
    takerTag: z.string(),
    makerTag: z.string(),
    timestampMs: z.number().int().nonnegative(),
    sequence: z.number().int().nonnegative().safe(),
  }),
  z.object({
    type: z.literal("candle"),
    market: z.string(),
    interval: candleIntervalSchema,
    candle: candleSchema,
  }),
  z.object({ type: z.literal("stats"), stats: wsStatsSchema }),
  wsCurveSchema,
]);
export type WsMessage = z.infer<typeof wsMessageSchema>;

export const MIN_LATENCY_SAMPLE_SIZE = 20;

// ---------------------------------------------------------------------------
// Dev trading (POST /v1/dev/orders, POST /v1/dev/cancel-all, GET /v1/dev/trader)
// Registered only when VENUE=memory and DEV_TRADING=1.
// ---------------------------------------------------------------------------

export const devOrderResponseSchema = z.object({
  orderId: z.string(),
  tag: z.string(),
  status: orderStatusSchema,
  filledSize: z.string(),
  remainingSize: z.string(),
  reason: z.string().nullable(),
});

export const cancelAllResponseSchema = z.object({ cancelled: z.number().int().nonnegative() });

export const tokenBalanceSchema = z.object({ balance: z.string(), locked: z.string() });

export const perpPositionSchema = z.object({ size: z.string(), entryPrice: z.string() });

export const openOrderSchema = z.object({
  orderId: z.string(),
  tag: z.string(),
  market: z.string(),
  side: sideSchema,
  type: z.string(),
  price: z.string().nullable(),
  size: z.string(),
  remainingSize: z.string(),
  reduceOnly: z.boolean(),
  expiresAtMs: z.number().nullable().optional(),
});
export type OpenOrder = z.infer<typeof openOrderSchema>;

export const traderStateResponseSchema = z.object({
  trader: z.string(),
  equity: z.string(),
  balances: z.record(z.string(), tokenBalanceSchema),
  positions: z.record(z.string(), perpPositionSchema),
  openOrders: z.array(openOrderSchema),
});

export const fundResponseSchema = z.object({ amount: z.string(), reference: z.string() });

/** `{ error }` for a 400/409/429; see fund.ts and fund-ledger.ts. */
export const errorResponseSchema = z.object({ error: z.string() });
