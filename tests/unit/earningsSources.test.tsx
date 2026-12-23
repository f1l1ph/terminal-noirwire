import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { EarningsSources } from "@/components/EarningsSources";
import { isDisplayableSource } from "@/lib/market-data/earnings";
import { PRICE_SOURCE_NOTE, sourceLinks } from "@/lib/trading/earningsCopy";
import { earningsOf, release } from "./support/earningsFixtures";

const FILING = "https://www.sec.gov/Archives/edgar/data/1/000000000026000001-index.htm";
const PRICES = "https://query1.finance.yahoo.com/v8/finance/chart/NVDA?interval=1d";
const HISTORY = "https://stockanalysis.com/api/symbol/s/nvda/history?range=5Y&period=Daily";

describe("which sources are shown to people", () => {
  it("allows the regulator's filing page and no raw price endpoint", () => {
    expect(isDisplayableSource(FILING)).toBe(true);
    expect(isDisplayableSource(PRICES)).toBe(false);
    expect(isDisplayableSource(HISTORY)).toBe(false);
  });

  it("lists only the filing of each release, labelled with the day", () => {
    const earnings = earningsOf([
      release("2026-11-18", "3.00", { sources: [PRICES, HISTORY, FILING] }),
    ]);
    expect(sourceLinks(earnings)).toEqual([{ label: "Nov 18, 2026 results filing", url: FILING }]);
  });

  it("lists no link for a release whose sources are all raw endpoints", () => {
    const earnings = earningsOf([release("2026-11-18", "3.00", { sources: [PRICES, HISTORY] })]);
    expect(sourceLinks(earnings)).toEqual([]);
  });
});

describe("the sources disclosure", () => {
  it("links the filing, says where prices come from in words, and links no raw endpoint", () => {
    const html = renderToStaticMarkup(
      <EarningsSources
        earnings={earningsOf([
          release("2026-11-18", "3.00", { sources: [PRICES, HISTORY, FILING] }),
        ])}
      />,
    );
    expect(html).toContain(`href="${FILING}"`);
    expect(html).toContain("Nov 18, 2026 results filing");
    expect(html).toContain(PRICE_SOURCE_NOTE);
    expect(html).not.toContain("yahoo");
    expect(html).not.toContain("stockanalysis");
  });

  it("shows no link and no empty list when no source can be shown", () => {
    const html = renderToStaticMarkup(
      <EarningsSources
        earnings={earningsOf([release("2026-11-18", "3.00", { sources: [PRICES, HISTORY] })])}
      />,
    );
    expect(html).not.toContain("<a ");
    expect(html).not.toContain("<ul");
    expect(html).toContain(PRICE_SOURCE_NOTE);
  });
});
