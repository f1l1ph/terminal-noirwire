import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MarketContextBar, MarketDetails } from "@/components/MarketContextBar";
import { fundingTermsOf } from "@/lib/rollup/markets";
import { MARKET_KIND_CODE } from "@/lib/rollup/sdk";
import { fundingCapText, fundingExplanation, fundingScheduleText } from "@/lib/trading/funding";
import type { MarketInfo } from "@/lib/market-data/types";
import type { FundingTerms } from "@/lib/trading/types";

const NOW = 1_800_000_000_000;

const SOL: MarketInfo = {
  id: "NSOL-PERP",
  kind: "perp",
  base: "SOL",
  quote: "nUSD",
  tickSize: "0.010000",
  lotSize: "0.001000",
  maxLeverage: 5,
  markPrice: "150.000000",
  markPriceUpdatedAtMs: NOW,
  change24hPercent: 0,
  volume24h: "0",
  openInterest: "0",
};

const SOL_SPOT: MarketInfo = { ...SOL, id: "NSOL-NUSD", kind: "spot" };

const EVERY_MINUTE: FundingTerms = { intervalSeconds: 60, capBps: 50 };

describe("the funding schedule a market account states", () => {
  it("is read from a perpetual market's interval and cap", () => {
    const chain = {
      params: { kind: MARKET_KIND_CODE.perp, fundingInterval: 60n, fundingCapBps: 50 },
    };
    expect(fundingTermsOf(chain)).toEqual({ intervalSeconds: 60, capBps: 50 });
  });

  it("is none for a spot market, which pays no funding", () => {
    const chain = {
      params: { kind: MARKET_KIND_CODE.spot, fundingInterval: 60n, fundingCapBps: 50 },
    };
    expect(fundingTermsOf(chain)).toBeNull();
  });

  it("is none for a perpetual account that states no interval", () => {
    const chain = {
      params: { kind: MARKET_KIND_CODE.perp, fundingInterval: 0n, fundingCapBps: 50 },
    };
    expect(fundingTermsOf(chain)).toBeNull();
  });
});

describe("how the funding schedule reads", () => {
  it("names the interval in the largest whole unit", () => {
    expect(fundingScheduleText(EVERY_MINUTE)).toMatch(/minute/);
    expect(fundingScheduleText({ intervalSeconds: 3_600, capBps: 50 })).toMatch(/hour/);
    expect(fundingScheduleText({ intervalSeconds: 28_800, capBps: 50 })).toMatch(/\b8 hours\b/);
    expect(fundingScheduleText({ intervalSeconds: 90, capBps: 50 })).toMatch(/\b90 seconds\b/);
  });

  it("states the cap as a percentage of a position's value over the program's 8 hour period", () => {
    const text = fundingCapText(EVERY_MINUTE);
    expect(text).toContain("0.5%");
    expect(text).toMatch(/\b8 hours\b/);
  });
});

function bar(market: MarketInfo, funding?: FundingTerms): string {
  return renderToStaticMarkup(
    <MarketContextBar
      market={market}
      mark={{ price: "150.000000", time: NOW }}
      now={NOW}
      quoteSymbol="nUSD"
      funding={funding}
      markets={[market]}
      onSelectMarket={() => {}}
      viewOnlyIds={new Set()}
    />,
  );
}

describe("the market bar's funding figure", () => {
  it("shows a perpetual's schedule once its account has been read", () => {
    const html = bar(SOL, EVERY_MINUTE);
    expect(html).toContain("Funding");
    expect(html).toContain(fundingScheduleText(EVERY_MINUTE));
  });

  it("is left out until the schedule is known", () => {
    expect(bar(SOL)).not.toContain(fundingScheduleText(EVERY_MINUTE));
  });

  it("is left out for a spot market", () => {
    expect(bar(SOL_SPOT, EVERY_MINUTE)).not.toContain(fundingScheduleText(EVERY_MINUTE));
  });
});

describe("the market details", () => {
  it("state a perpetual's funding cap and explain funding", () => {
    const html = renderToStaticMarkup(<MarketDetails market={SOL} funding={EVERY_MINUTE} />);
    expect(html).toContain("0.5%");
    for (const sentence of fundingExplanation(EVERY_MINUTE)) expect(html).toContain(sentence);
  });

  it("explain funding for a perpetual even before its cap is known", () => {
    const html = renderToStaticMarkup(<MarketDetails market={SOL} />);
    expect(html).not.toContain("%");
    for (const sentence of fundingExplanation(undefined)) expect(html).toContain(sentence);
  });

  it("say nothing of funding for a spot market", () => {
    const html = renderToStaticMarkup(<MarketDetails market={SOL_SPOT} funding={EVERY_MINUTE} />);
    expect(html).not.toMatch(/funding/i);
  });
});
