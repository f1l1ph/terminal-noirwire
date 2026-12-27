"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { formatDecimal, formatUpdatedAge, UNAVAILABLE } from "@/lib/format";
import type { MarketInfo } from "@/lib/market-data/types";
import { marketDisplayName } from "@/lib/market-data/displayName";
import {
  marketSections,
  pickerKeyAction,
  searchMarkets,
  type PickerFocus,
} from "@/lib/market-data/marketPicker";
import { ageMs, isStale, STALE_MARK_MS } from "@/lib/market-data/selectors";
import { shownPriceDecimals } from "@/lib/market-data/precision";
import { sessionAt } from "@/lib/market-data/session";
import { SESSION_NOT_AVAILABLE, type SessionAdapter } from "@/lib/trading/sessionAdapter";
import { closedTagText } from "@/lib/trading/sessionOrders";
import { input, sectionLabel } from "@/components/ui/styles";

type Mark = { price: string; time: number } | null;

const NO_VIEW_ONLY: ReadonlySet<string> = new Set();

function changeClass(change: number | null | undefined): string {
  if (change === null || change === undefined) return "text-faint";
  return change >= 0 ? "text-safe" : "text-danger";
}

function changeText(change: number | null | undefined): string {
  if (change === null || change === undefined) return "";
  return `${change >= 0 ? "+" : ""}${change.toFixed(2)}%`;
}

function MarketRow({
  market,
  selected,
  selectedMark,
  now,
  viewOnly,
  closedTag,
  onSelect,
  onKeyDown,
  buttonRef,
}: {
  /** The "Closed until ..." tag for this market, or null while it is not closed. */
  closedTag: string | null;
  market: MarketInfo;
  selected: boolean;
  selectedMark: Mark;
  now: number;
  viewOnly: boolean;
  onSelect: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
  buttonRef: (element: HTMLButtonElement | null) => void;
}) {
  const live = selected && selectedMark !== null;
  const price = live ? selectedMark.price : market.markPrice;
  const updatedAtMs = live ? selectedMark.time : market.markPriceUpdatedAtMs;
  const age = ageMs(updatedAtMs, now);
  const old = age !== null && isStale(updatedAtMs, now, STALE_MARK_MS);
  return (
    <li>
      <button
        ref={buttonRef}
        type="button"
        aria-pressed={selected}
        data-initial-focus={selected ? "" : undefined}
        onClick={onSelect}
        onKeyDown={onKeyDown}
        className={`rounded-tile flex min-h-11 w-full flex-col gap-0.5 px-2 py-1.5 text-left transition-colors ${
          selected ? "bg-elevated text-ink-strong" : "text-dim hover:bg-surface-raised"
        }`}
      >
        <span className="tnum grid w-full grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-2">
          <span className="truncate text-[13px] font-medium">{marketDisplayName(market.id)}</span>
          <span className="text-ink text-[12px]">
            {price ? formatDecimal(price, shownPriceDecimals(market)) : UNAVAILABLE}
          </span>
          <span className="text-faint truncate text-[12px]">{market.name ?? ""}</span>
          <span className={`${changeClass(market.change24hPercent)} text-[12px]`}>
            {changeText(market.change24hPercent)}
          </span>
        </span>
        {(closedTag !== null || viewOnly || old) && (
          <span className="flex flex-wrap items-baseline gap-x-2 text-[11px]">
            {closedTag !== null && <span className="text-warning">{closedTag}</span>}
            {viewOnly && <span className="text-faint">View only</span>}
            {old && <span className="text-faint">{formatUpdatedAge(age)}</span>}
          </span>
        )}
      </button>
    </li>
  );
}

/**
 * Every listed market, grouped under the venue's own headings, with a search
 * box over symbol and name. Arrow keys move through the rows (up from the
 * first returns to the search box), Home and End jump, Enter in the search
 * box picks the first match. Escape in the search box clears it (a popover
 * or sheet holding the list closes on Escape instead).
 */
export function MarketSwitcher({
  markets,
  selectedId,
  selectedMark,
  onSelect,
  now,
  viewOnlyIds = NO_VIEW_ONLY,
  autoFocusSearch = false,
  session = SESSION_NOT_AVAILABLE,
}: {
  /** Where each market's trading session comes from; a market it holds no state for follows its listed session. */
  session?: SessionAdapter;
  markets: MarketInfo[];
  selectedId: string;
  /** The mark the price header shows for the selected market, so the list row reads the same price and age. */
  selectedMark: Mark;
  onSelect: (id: string) => void;
  now: number;
  /** Listed markets this terminal shows but cannot trade here. */
  viewOnlyIds?: ReadonlySet<string>;
  /** Puts the cursor in the search box on open, for a list that opens on demand with a keyboard at hand. Inside a dialog the selected row takes focus instead (it is marked for the dialog's initial focus), so a phone's keyboard does not cover the list. */
  autoFocusSearch?: boolean;
}) {
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const sections = marketSections(searchMarkets(markets, query));
  const shown = sections.flatMap((section) => section.markets);
  const firstRowOf = sections.map((_, at) =>
    sections.slice(0, at).reduce((count, section) => count + section.markets.length, 0),
  );

  useEffect(() => {
    if (autoFocusSearch) searchRef.current?.focus();
  }, [autoFocusSearch]);

  function onKey(event: KeyboardEvent<HTMLElement>, from: PickerFocus) {
    if (from === "search" && event.key === "Escape" && query !== "") {
      setQuery("");
      return;
    }
    const action = pickerKeyAction(event.key, from, shown.length);
    if (!action) return;
    event.preventDefault();
    if ("select" in action) {
      const market = shown[action.select];
      if (market) onSelect(market.id);
      return;
    }
    if (action.focus === "search") searchRef.current?.focus();
    else rowRefs.current[action.focus]?.focus();
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 p-1.5 pb-1">
        <input
          ref={searchRef}
          type="search"
          aria-label="Search markets"
          placeholder="Search markets"
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => onKey(event, "search")}
          className={`${input} min-h-9 py-1.5 text-[13px] max-[899px]:min-h-11`}
        />
      </div>
      <nav
        aria-label="Markets"
        className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-1.5 pt-0"
      >
        {shown.length === 0 && (
          <p className="text-faint px-2 py-3 text-[12px]">No market matches your search.</p>
        )}
        {sections.map((section, sectionAt) => (
          <div key={section.heading ?? "ungrouped"} className="flex flex-col gap-1">
            {section.heading && <h3 className={`${sectionLabel} px-2 pt-2`}>{section.heading}</h3>}
            <ul className="flex flex-col gap-1">
              {section.markets.map((market, rowAt) => {
                const at = firstRowOf[sectionAt] + rowAt;
                return (
                  <MarketRow
                    key={market.id}
                    market={market}
                    selected={market.id === selectedId}
                    selectedMark={selectedMark}
                    now={now}
                    viewOnly={viewOnlyIds.has(market.id)}
                    closedTag={closedTagText(
                      sessionAt(market, now),
                      session.session(market.id),
                      now,
                    )}
                    onSelect={() => onSelect(market.id)}
                    onKeyDown={(event) => onKey(event, at)}
                    buttonRef={(element) => {
                      rowRefs.current[at] = element;
                    }}
                  />
                );
              })}
            </ul>
          </div>
        ))}
      </nav>
    </div>
  );
}
