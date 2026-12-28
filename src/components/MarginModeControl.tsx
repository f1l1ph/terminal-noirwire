"use client";

import { useId, useState } from "react";
import { useUpgradePaused } from "@/components/UpgradePause";
import type { MarginAdapter, MarginMode, MarketMarginState } from "@/lib/trading/marginAdapter";
import {
  isolatedUnavailable,
  MODE_EXPLANATION,
  MODE_LABEL,
  modeChange,
} from "@/lib/trading/marginMode";

const MODES: MarginMode[] = ["cross", "isolated"];

/**
 * The order ticket's margin mode switch, Cross or Isolated. It shows why the
 * mode cannot change while it is locked, and says what each mode means.
 * Nothing is drawn where margin modes are not available.
 */
export function MarginModeControl({
  market,
  state,
  adapter,
}: {
  market: string;
  state: MarketMarginState | null;
  adapter: MarginAdapter;
}) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const noteId = useId();
  const upgradePaused = useUpgradePaused();
  if (!state) return null;

  const change = modeChange(state);
  const noSlot = isolatedUnavailable(state);
  const note = !change.allowed ? change.text : noSlot;

  const choose = (mode: MarginMode) => {
    if (mode === state.mode || busy) return;
    setBusy(true);
    setFailure(null);
    adapter
      .setMarginMode(market, mode)
      .then((result) => {
        if (!result.ok) setFailure(result.reason);
      })
      .finally(() => setBusy(false));
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div
        className="bg-surface-raised border-line flex gap-0.5 rounded-full border p-0.5"
        role="group"
        aria-label="Margin mode"
        aria-describedby={note ? noteId : undefined}
      >
        {MODES.map((mode) => {
          const blocked =
            mode !== state.mode && (!change.allowed || (mode === "isolated" && noSlot !== null));
          return (
            <button
              key={mode}
              type="button"
              aria-pressed={state.mode === mode}
              disabled={blocked || busy || upgradePaused}
              onClick={() => choose(mode)}
              className={`h-8 flex-1 rounded-full text-[12px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 max-[899px]:h-11 ${
                state.mode === mode
                  ? "bg-ink-strong text-(--color-base)"
                  : "text-dim hover:text-ink"
              }`}
            >
              {MODE_LABEL[mode]}
            </button>
          );
        })}
      </div>
      {note && (
        <p
          id={noteId}
          role="status"
          className={`${!change.allowed && change.checking ? "text-dim" : "text-warning"} text-[11px]`}
        >
          {note}
        </p>
      )}
      {failure && (
        <p role="alert" className="text-danger text-[11px]">
          {failure}
        </p>
      )}
      <ul className="text-faint flex flex-col gap-0.5 text-[11px]">
        {MODES.map((mode) => (
          <li key={mode}>{MODE_EXPLANATION[mode]}</li>
        ))}
      </ul>
    </div>
  );
}
