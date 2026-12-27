"use client";

import { useCallback, useId, useRef, useState, type FocusEvent } from "react";
import { useDismissOnOutside } from "@/components/hooks/useDismissOnOutside";
import { MarketSwitcher } from "@/components/MarketSwitcher";
import { Dialog } from "@/components/ui/Dialog";
import { marketDisplayName } from "@/lib/market-data/displayName";
import type { MarketInfo } from "@/lib/market-data/types";
import type { SessionAdapter } from "@/lib/trading/sessionAdapter";

type Mark = { price: string; time: number } | null;

function ChevronIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 12 12" className="text-faint h-3 w-3 shrink-0">
      <path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

/**
 * The market on screen as a button that opens the markets list: a popover
 * under it on a desktop, a sheet from the bottom edge on a phone. Picking a
 * market closes the list and hands focus back to the button. The popover
 * also closes once focus leaves it, so Tab never reaches a control it covers;
 * a press on its own surface keeps focus inside it.
 */
export function MarketMenu({
  market,
  markets,
  selectedMark,
  onSelect,
  now,
  viewOnlyIds,
  placement,
  session,
}: {
  session?: SessionAdapter;
  market: MarketInfo | undefined;
  markets: MarketInfo[];
  /** The selected market's live mark, so its row reads the same price as the header. */
  selectedMark: Mark;
  onSelect: (id: string) => void;
  now: number;
  viewOnlyIds?: ReadonlySet<string>;
  placement: "popover" | "sheet";
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const titleId = useId();
  const close = useCallback(() => setOpen(false), []);
  useDismissOnOutside(open && placement === "popover", rootRef, close, () =>
    triggerRef.current?.focus(),
  );
  const symbol = marketDisplayName(market?.id ?? "");

  function pick(id: string) {
    onSelect(id);
    setOpen(false);
    triggerRef.current?.focus();
  }

  const list = (
    <MarketSwitcher
      markets={markets}
      selectedId={market?.id ?? ""}
      selectedMark={selectedMark}
      onSelect={pick}
      now={now}
      viewOnlyIds={viewOnlyIds}
      session={session}
      autoFocusSearch={placement === "popover"}
    />
  );

  function closeWhenFocusLeaves(event: FocusEvent<HTMLDivElement>) {
    if (placement !== "popover") return;
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) close();
  }

  return (
    <div ref={rootRef} className="relative shrink-0" onBlur={closeWhenFocusLeaves}>
      <button
        ref={triggerRef}
        type="button"
        aria-label={`Market ${symbol}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => setOpen((value) => !value)}
        disabled={markets.length === 0}
        className="border-line text-ink-strong hover:bg-surface-raised rounded-tile inline-flex min-h-9 items-center gap-1.5 border px-2.5 text-[13px] font-medium transition-colors max-[899px]:min-h-11"
      >
        <span>{symbol || "Markets"}</span>
        <ChevronIcon />
      </button>
      {open && placement === "popover" && (
        <div
          id={listId}
          role="dialog"
          aria-label="Choose a market"
          tabIndex={-1}
          className="bg-surface border-line-strong rounded-panel absolute top-full left-0 z-30 mt-1 flex h-[min(70dvh,560px)] w-[22rem] max-w-[calc(100vw-2rem)] flex-col border shadow-lg outline-none"
        >
          {list}
        </div>
      )}
      {open && placement === "sheet" && (
        <Dialog name={{ titleId }} onDismiss={close} placement="sheet">
          <div id={listId} className="flex h-[80dvh] min-h-0 flex-col">
            <div className="flex shrink-0 items-center justify-between gap-2 px-3 pt-3">
              <h2 id={titleId} className="text-ink-strong text-[15px] font-medium">
                Markets
              </h2>
              <button
                type="button"
                onClick={close}
                className="text-dim hover:text-ink rounded-tile min-h-11 px-3 text-[13px]"
              >
                Close
              </button>
            </div>
            {list}
          </div>
        </Dialog>
      )}
    </div>
  );
}
