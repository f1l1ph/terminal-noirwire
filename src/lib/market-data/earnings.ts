import { z } from "zod";
import shipped from "@/data/earnings.json";

/**
 * Company earnings for the stock markets, kept by hand in
 * `src/data/earnings.json` and read on this device only: past releases with
 * the price move each one brought, and the next release date. Dates are
 * calendar days in New York, where these companies list.
 */
export const RELEASE_DATE_ZONE = "America/New_York";

/** The hosts whose links are meant for people to open. The data file keeps every source for its audit trail; only these are shown. */
const DISPLAYABLE_SOURCE_HOSTS: ReadonlySet<string> = new Set(["www.sec.gov"]);

/** Whether a source link is a page for people, not a raw data endpoint. */
export function isDisplayableSource(url: string): boolean {
  return DISPLAYABLE_SOURCE_HOSTS.has(new URL(url).hostname);
}

const day = z.iso.date();
const source = z.url({ protocol: /^https$/ });

/** A signed percent with at most two decimals, so each move is a whole number of basis points. */
const movePercent = z.string().regex(/^-?\d{1,3}(\.\d{1,2})?$/);

const timing = z.enum(["before-open", "after-close"]);

const releaseSchema = z.object({
  date: day,
  timing,
  movePercent,
  sources: z.array(source).min(1),
});

const stockSchema = z.object({
  releases: z.array(releaseSchema),
  next: z.object({
    date: day.nullable(),
    /** Given once the company has announced it; until then its latest release's timing stands in. */
    timing: timing.optional(),
    confirmed: z.boolean(),
    source: source.nullable(),
  }),
});

const earningsSchema = z.object({
  updated: day,
  stocks: z.record(z.string(), stockSchema),
});

type EarningsRelease = z.infer<typeof releaseSchema>;
export type ReleaseTiming = EarningsRelease["timing"];
export type EarningsData = z.infer<typeof earningsSchema>;

/** One company's earnings, with its ticker and the day the file was last updated. */
export interface MarketEarnings extends z.infer<typeof stockSchema> {
  ticker: string;
  updated: string;
}

/** The earnings data, or null when it does not fit the expected shape. */
export function parseEarnings(raw: unknown): EarningsData | null {
  const parsed = earningsSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export const EARNINGS: EarningsData | null = parseEarnings(shipped);

/** The company each stock market follows, by market id. A market not listed has no earnings. */
const STOCK_TICKERS: ReadonlyMap<string, string> = new Map([
  ["NNVDA-PERP", "NVDA"],
  ["NTSLA-PERP", "TSLA"],
  ["NAAPL-PERP", "AAPL"],
  ["NGME-PERP", "GME"],
]);

/** The earnings of the company `marketId` follows, or null when it follows none or the data has no entry for it. */
export function earningsFor(data: EarningsData | null, marketId: string): MarketEarnings | null {
  const ticker = STOCK_TICKERS.get(marketId);
  const stock = ticker === undefined ? undefined : data?.stocks[ticker];
  if (!data || ticker === undefined || !stock) return null;
  return { ...stock, ticker, updated: data.updated };
}
