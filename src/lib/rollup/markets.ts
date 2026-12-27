import type { FundingTerms } from "../trading/types";
import type { PublicDeployment } from "./deployment";
import { MARKET_KIND_CODE, type decodeMarketAccount } from "./sdk";

type DeploymentMarket = PublicDeployment["markets"][number];
type ChainMarket = ReturnType<typeof decodeMarketAccount>;

/**
 * What this build knows about each market without asking anyone: the base
 * asset the market account must name, and how many decimals that asset
 * counts in. Base decimals are not on chain at all (a perpetual's base is
 * not a token), so they cannot be checked against the rollup; they are
 * pinned here instead, and a market this table does not list is not traded.
 * Mirrors the order book's own deployment descriptions (`ops/deployment.ts`
 * in that repository): the test deployment names the SOL perpetual's base
 * NSOL, the USDC deployment names the same market's base SOL.
 */
const PINNED_MARKETS: Record<string, { baseSymbols: readonly string[]; baseDecimals: number }> = {
  "NSOL-PERP": { baseSymbols: ["NSOL", "SOL"], baseDecimals: 9 },
  "NNVDA-PERP": { baseSymbols: ["NNVDA"], baseDecimals: 6 },
  "NSOL-NUSD": { baseSymbols: ["NSOL"], baseDecimals: 9 },
};

/**
 * The quote tokens this build trades in, all at 6 decimals (see units.ts):
 * the test deployment's nUSD and the USDC deployment's USDC. A market's
 * account and its deployment entry must both name the same one.
 */
const QUOTE_SYMBOLS: readonly string[] = ["NUSD", "USDC"];
export const QUOTE_DECIMALS = 6;

/** The pinned base decimals of a market this build trades, or null for one it does not. */
export function pinnedBaseDecimals(symbol: string): number | null {
  return PINNED_MARKETS[symbol]?.baseDecimals ?? null;
}

/**
 * Whether a listed market can be traded through the rollup: this build pins
 * it and the deployment description (already narrowed to the pinned market
 * ids on mainnet) names it. Null while the description has not loaded, so a
 * pinned market is not called view only before anyone knows. A market that
 * fails this is still listed and charted; only its orders are refused.
 */
export function tradableHere(symbol: string, deployment: PublicDeployment | null): boolean | null {
  if (pinnedBaseDecimals(symbol) === null) return false;
  if (deployment === null) return null;
  return deployment.markets.some((market) => market.symbol === symbol);
}

const sameSymbol = (a: string, b: string) => a.toUpperCase() === b.toUpperCase();
const oneOf = (symbol: string, symbols: readonly string[]) =>
  symbols.some((pinned) => sameSymbol(symbol, pinned));

/**
 * The pin of a market this build's own table does not list, where a launch
 * table is given: the base asset its account names, at the decimals that
 * table states for it (base symbol in capitals to decimals).
 */
function launchPin(
  chainBaseSymbol: string,
  launchBases: ReadonlyMap<string, number> | undefined,
): (typeof PINNED_MARKETS)[string] | undefined {
  const baseDecimals = launchBases?.get(chainBaseSymbol.toUpperCase());
  return baseDecimals === undefined ? undefined : { baseSymbols: [chainBaseSymbol], baseDecimals };
}

/**
 * Whether a `/v1/deployment` market entry says the same as the market
 * account the rollup holds at that market's address, and as this build's
 * pins: the market id the account was made for, its kind, its lot and tick,
 * its base and quote assets, and (for a spot market) the mints the
 * Exchange account registered at the account's token indices. Anything the
 * service could report differently from the chain is compared, so a wrong
 * or swapped entry cannot change how a typed size or price is signed.
 */
export function marketMatchesChain(
  market: DeploymentMarket,
  chain: ChainMarket,
  exchangeMints: readonly string[],
  launchBases?: ReadonlyMap<string, number>,
): boolean {
  const pinned = PINNED_MARKETS[market.symbol] ?? launchPin(chain.baseSymbol, launchBases);
  if (!pinned) return false;
  const kind = market.kind === "perp" ? MARKET_KIND_CODE.perp : MARKET_KIND_CODE.spot;
  const quoteMatches =
    oneOf(chain.quoteSymbol, QUOTE_SYMBOLS) &&
    sameSymbol(market.quoteToken.symbol, chain.quoteSymbol) &&
    market.quoteToken.decimals === QUOTE_DECIMALS &&
    market.quoteDecimals === QUOTE_DECIMALS &&
    exchangeMints[chain.params.quoteToken] === market.quoteToken.mint;
  const baseMatches =
    oneOf(chain.baseSymbol, pinned.baseSymbols) &&
    market.baseDecimals === pinned.baseDecimals &&
    (market.kind === "perp"
      ? market.baseToken === null
      : market.baseToken !== null &&
        sameSymbol(market.baseToken.symbol, chain.baseSymbol) &&
        market.baseToken.decimals === pinned.baseDecimals &&
        exchangeMints[chain.params.baseToken] === market.baseToken.mint);
  return (
    chain.header.marketId === market.marketId &&
    chain.params.marketId === market.marketId &&
    chain.params.kind === kind &&
    chain.params.baseLot.toString() === market.lotSize &&
    chain.params.tick.toString() === market.tick &&
    quoteMatches &&
    baseMatches
  );
}

/**
 * A perpetual market account's funding schedule: its interval and its cap.
 * Null for a spot market, which pays no funding, and for an account that
 * states no interval. The funding index and the time of the last update are
 * kept in the market's book, which only the program can read, so neither
 * the rate in force nor the time of the next payment is known here.
 */
export function fundingTermsOf(chain: {
  params: Pick<ChainMarket["params"], "kind" | "fundingInterval" | "fundingCapBps">;
}): FundingTerms | null {
  const { kind, fundingInterval, fundingCapBps } = chain.params;
  if (kind !== MARKET_KIND_CODE.perp || fundingInterval <= 0n) return null;
  return { intervalSeconds: Number(fundingInterval), capBps: fundingCapBps };
}
