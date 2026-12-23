/** The venue's test-token prefix, before the symbols it lists markets under. */
const TEST_TOKEN_PREFIX = /^N(?=(?:SOL|BTC|ETH|HYPE|NVDA|TSLA|AAPL|GME|SPYX|XAU|XAG)-)/;

/** A market id as a trader reads it: the venue's test-token N prefix is dropped (NSOL-PERP shows as SOL-PERP). */
export function marketDisplayName(id: string): string {
  return id.replace(TEST_TOKEN_PREFIX, "");
}
