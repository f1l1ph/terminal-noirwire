import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MarketSwitcher } from "@/components/MarketSwitcher";
import {
  marketSections,
  pickSelectedMarket,
  pickerKeyAction,
  searchMarkets,
} from "@/lib/market-data/marketPicker";
import { closedBadgeText } from "@/lib/market-data/session";
import type { MarketInfo } from "@/lib/market-data/types";

const NOW = 1_800_000_000_000;

function market(id: string, over: Partial<MarketInfo> = {}): MarketInfo {
  return {
    id,
    kind: "perp",
    base: id.replace(/^N/, "").replace(/-.*$/, ""),
    quote: "nUSD",
    tickSize: "0.010000",
    lotSize: "0.001000",
    maxLeverage: 5,
    markPrice: "100.000000",
    markPriceUpdatedAtMs: NOW,
    change24hPercent: 0,
    volume24h: "0",
    openInterest: "0",
    ...over,
  };
}

const LISTED = [
  market("NXAU-PERP", { group: "metal", name: "Gold" }),
  market("NSOL-PERP", { group: "crypto", name: "Solana" }),
  market("NSPYX-PERP", { group: "index", name: "S&P 500 token" }),
  market("NNVDA-PERP", { group: "stock", name: "NVIDIA", base: "NVDAx" }),
  market("NBTC-PERP", { group: "crypto", name: "Bitcoin" }),
  market("NGME-PERP", {
    group: "stock",
    name: "GameStop",
    session: { open: false, nextChangeAtMs: NOW + 3_600_000 },
  }),
];

const OLD_SERVICE = [
  market("NSOL-PERP"),
  market("NNVDA-PERP", { base: "NVDAx" }),
  market("NSOL-NUSD", { kind: "spot" }),
];

describe("grouping the markets list", () => {
  it("shows Crypto, Stocks, Index and Metals in that order, keeping the venue's order inside each", () => {
    const sections = marketSections(LISTED);
    expect(sections.map((section) => section.heading)).toEqual([
      "Crypto",
      "Stocks",
      "Index",
      "Metals",
    ]);
    expect(sections[0].markets.map((item) => item.id)).toEqual(["NSOL-PERP", "NBTC-PERP"]);
    expect(sections[1].markets.map((item) => item.id)).toEqual(["NNVDA-PERP", "NGME-PERP"]);
  });

  it("lists a service's markets as one plain list when it sends no groups", () => {
    const sections = marketSections(OLD_SERVICE);
    expect(sections).toHaveLength(1);
    expect(sections[0].heading).toBeNull();
    expect(sections[0].markets.map((item) => item.id)).toEqual([
      "NSOL-PERP",
      "NNVDA-PERP",
      "NSOL-NUSD",
    ]);
  });

  it("puts a market of an unknown group first, without a heading, instead of dropping it", () => {
    const sections = marketSections([...LISTED, market("NBOND-PERP", { group: "bond" })]);
    expect(sections[0]).toMatchObject({ heading: null });
    expect(sections[0].markets.map((item) => item.id)).toEqual(["NBOND-PERP"]);
  });
});

describe("searching the markets list", () => {
  const ids = (query: string) => searchMarkets(LISTED, query).map((item) => item.id);

  it("matches the symbol a trader reads, ignoring case", () => {
    expect(ids("sol")).toEqual(["NSOL-PERP"]);
    expect(ids("BTC-PERP")).toEqual(["NBTC-PERP"]);
  });

  it("matches the name", () => {
    expect(ids("game")).toEqual(["NGME-PERP"]);
    expect(ids("  gold ")).toEqual(["NXAU-PERP"]);
  });

  it("shows every market for an empty query and none for a miss", () => {
    expect(ids("")).toHaveLength(LISTED.length);
    expect(ids("dogecoin")).toEqual([]);
  });
});

describe("moving through the markets list with the keyboard", () => {
  it("goes from the search box to the first row, and picks it on Enter", () => {
    expect(pickerKeyAction("ArrowDown", "search", 3)).toEqual({ focus: 0 });
    expect(pickerKeyAction("Enter", "search", 3)).toEqual({ select: 0 });
  });

  it("walks the rows and stops at the last one", () => {
    expect(pickerKeyAction("ArrowDown", 0, 3)).toEqual({ focus: 1 });
    expect(pickerKeyAction("ArrowDown", 2, 3)).toEqual({ focus: 2 });
    expect(pickerKeyAction("ArrowUp", 2, 3)).toEqual({ focus: 1 });
  });

  it("returns to the search box above the first row", () => {
    expect(pickerKeyAction("ArrowUp", 0, 3)).toEqual({ focus: "search" });
  });

  it("jumps with Home and End", () => {
    expect(pickerKeyAction("Home", 2, 3)).toEqual({ focus: 0 });
    expect(pickerKeyAction("End", 0, 3)).toEqual({ focus: 2 });
  });

  it("does nothing with no rows, or for any other key", () => {
    expect(pickerKeyAction("Enter", "search", 0)).toBeNull();
    expect(pickerKeyAction("ArrowDown", "search", 0)).toBeNull();
    expect(pickerKeyAction("a", 1, 3)).toBeNull();
    expect(pickerKeyAction("Tab", "search", 3)).toBeNull();
  });
});

describe("the market a terminal opens on", () => {
  it("is the first perpetual the service lists, when nothing was chosen", () => {
    expect(pickSelectedMarket([market("NSOL-NUSD", { kind: "spot" }), ...LISTED], null)).toBe(
      "NXAU-PERP",
    );
  });

  it("is the trader's choice while the service lists it, else the first perpetual", () => {
    expect(pickSelectedMarket(LISTED, "NBTC-PERP")).toBe("NBTC-PERP");
    expect(pickSelectedMarket(LISTED, "NGONE-PERP")).toBe("NXAU-PERP");
  });

  it("is the first market when none is a perpetual, and none before a list has loaded", () => {
    expect(pickSelectedMarket([market("NSOL-NUSD", { kind: "spot" })], null)).toBe("NSOL-NUSD");
    expect(pickSelectedMarket([], null)).toBe("");
  });
});

describe("the markets list", () => {
  function render(markets: MarketInfo[], viewOnlyIds: ReadonlySet<string> = new Set()) {
    return renderToStaticMarkup(
      <MarketSwitcher
        markets={markets}
        selectedId="NSOL-PERP"
        selectedMark={{ price: "150.000000", time: NOW }}
        onSelect={() => {}}
        now={NOW}
        viewOnlyIds={viewOnlyIds}
      />,
    );
  }

  it("has a labelled search box and a Markets navigation of one button per market", () => {
    const html = render(LISTED);
    expect(html).toMatch(/<input[^>]*type="search"[^>]*aria-label="Search markets"/);
    expect(html).toContain('<nav aria-label="Markets"');
    expect(html.match(/<button/g)).toHaveLength(LISTED.length);
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
  });

  it("names every row by its symbol first, so it can be found by name", () => {
    const html = render(LISTED);
    const firstTextOfRows = [...html.matchAll(/<button[^>]*>.*?<span[^>]*>([^<]+)<\/span>/g)].map(
      (match) => match[1],
    );
    expect(firstTextOfRows).toEqual([
      "SOL-PERP",
      "BTC-PERP",
      "NVDA-PERP",
      "GME-PERP",
      "SPYX-PERP",
      "XAU-PERP",
    ]);
  });

  it("shows the group headings only for a service that sends groups", () => {
    const headings = (html: string) =>
      [...html.matchAll(/<h3[^>]*>([^<]+)<\/h3>/g)].map((match) => match[1]);
    expect(headings(render(LISTED))).toEqual(["Crypto", "Stocks", "Index", "Metals"]);
    expect(headings(render(OLD_SERVICE))).toEqual([]);
  });

  it("marks the closed market and a view-only one, and only those", () => {
    const html = render(LISTED, new Set(["NXAU-PERP"]));
    const closedBadge = closedBadgeText(NOW + 3_600_000, NOW);
    expect(html.split(closedBadge)).toHaveLength(2);
    expect(html.match(/View only/g)).toHaveLength(1);
    expect(render(OLD_SERVICE)).not.toMatch(/Closed|View only/);
  });
});
