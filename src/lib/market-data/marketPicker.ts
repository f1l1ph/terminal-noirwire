import { marketDisplayName } from "./displayName";
import { MARKET_GROUPS, type MarketGroup, type MarketInfo } from "./types";

const GROUP_HEADINGS: Record<MarketGroup, string> = {
  crypto: "Crypto",
  stock: "Stocks",
  index: "Index",
  metal: "Metals",
};

export interface MarketSection {
  /** Null for the markets listed without a group this build knows. */
  heading: string | null;
  markets: MarketInfo[];
}

function knownGroup(group: string | undefined): MarketGroup | null {
  return (MARKET_GROUPS as readonly string[]).includes(group ?? "") ? (group as MarketGroup) : null;
}

/**
 * The list's sections in a fixed order: the markets with no group this build
 * knows come first, without a heading (every market of a service that sends
 * no groups), then Crypto, Stocks, Index and Metals. Inside a section the
 * markets keep the venue's own order, and an empty section is left out.
 */
export function marketSections(markets: readonly MarketInfo[]): MarketSection[] {
  const ungrouped = markets.filter((market) => knownGroup(market.group) === null);
  const sections: MarketSection[] = [{ heading: null, markets: ungrouped }];
  for (const group of MARKET_GROUPS) {
    sections.push({
      heading: GROUP_HEADINGS[group],
      markets: markets.filter((market) => market.group === group),
    });
  }
  return sections.filter((section) => section.markets.length > 0);
}

/** The markets whose symbol, id, base or name holds the query, ignoring case and surrounding spaces; every market for an empty query. */
export function searchMarkets(markets: readonly MarketInfo[], query: string): MarketInfo[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...markets];
  return markets.filter((market) =>
    [marketDisplayName(market.id), market.id, market.base, market.name ?? ""].some((text) =>
      text.toLowerCase().includes(needle),
    ),
  );
}

/**
 * The market on screen: the trader's own choice while the venue lists it,
 * else the first perpetual it lists, else its first market. Empty until a
 * list has loaded.
 */
export function pickSelectedMarket(markets: readonly MarketInfo[], chosen: string | null): string {
  if (chosen !== null && markets.some((market) => market.id === chosen)) return chosen;
  return (markets.find((market) => market.kind === "perp") ?? markets[0])?.id ?? "";
}

/** Where focus is in the list: the search box, or the row at an index. */
export type PickerFocus = number | "search";
export type PickerAction = { focus: PickerFocus } | { select: number };

/**
 * What a key does in the markets list, from where focus is and how many rows
 * are shown. The arrow keys move between rows and up from the first row goes
 * back to the search box; Home and End jump to the first and last row; Enter
 * in the search box picks the first row. Null for any other key, and for a
 * move with no rows to move to. Enter on a row needs nothing here: it is a
 * button.
 */
export function pickerKeyAction(key: string, from: PickerFocus, rows: number): PickerAction | null {
  if (rows === 0) return null;
  const last = rows - 1;
  if (from === "search") {
    if (key === "ArrowDown") return { focus: 0 };
    if (key === "Enter") return { select: 0 };
    return null;
  }
  switch (key) {
    case "ArrowDown":
      return { focus: Math.min(from + 1, last) };
    case "ArrowUp":
      return { focus: from === 0 ? "search" : from - 1 };
    case "Home":
      return { focus: 0 };
    case "End":
      return { focus: last };
    default:
      return null;
  }
}
