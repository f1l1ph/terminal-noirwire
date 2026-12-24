"use client";

import { useId } from "react";
import { formatDecimal, formatFixedPoint } from "@/lib/format";
import { TRIGGER_KINDS, TRIGGER_NAME } from "@/lib/trading/triggers";
import type { ExitFieldView, MaxLoss, TicketExitsView } from "@/lib/trading/ticketExits";
import type { TriggerKind } from "@/lib/trading/types";
import { btnGhost, input } from "@/components/ui/styles";

const FIELD_ID: Record<TriggerKind, string> = {
  takeProfit: "exit-take-profit",
  stopLoss: "exit-stop-loss",
};

function outcomeLine(field: ExitFieldView, quoteUnit: string): string | null {
  if (field.outcome === null) return null;
  const gain = field.outcome >= 0n;
  const amount = formatFixedPoint(gain ? field.outcome : -field.outcome, 2, gain ? "down" : "up");
  return `${gain ? "Estimated profit" : "Estimated loss"} ${gain ? "+" : "-"}${amount} ${quoteUnit}`.trim();
}

/** The one line that says what the trade can cost, from the stop loss when there is one and from liquidation when there is not. */
export function MaxLossLine({ maxLoss, quoteUnit }: { maxLoss: MaxLoss; quoteUnit: string }) {
  const amount = formatFixedPoint(maxLoss.amount, 2, "up");
  return (
    <p className="text-ink tnum text-[12px]" data-basis={maxLoss.basis}>
      {maxLoss.basis === "stop"
        ? `You can lose about ${amount} ${quoteUnit}`.trim() +
          " on this trade if your stop loss is hit (estimate). A stop loss does not guarantee its price."
        : `${`You can lose up to ${amount} ${quoteUnit}`.trim()} on this trade (est.)`}
    </p>
  );
}

/**
 * The optional take profit and stop loss of a ticket: collapsed until opened,
 * each exit entered as a price or as a percent from the estimated entry.
 */
export function TicketExits({
  open,
  onToggle,
  view,
  long,
  quoteUnit,
  shownDecimals,
  protect,
  onProtectChange,
  onChange,
  onUseSafeStop,
}: {
  open: boolean;
  onToggle: () => void;
  view: TicketExitsView;
  long: boolean;
  quoteUnit: string;
  shownDecimals: number;
  protect: boolean;
  onProtectChange: (on: boolean) => void;
  onChange: (kind: TriggerKind, source: "price" | "percent", text: string) => void;
  onUseSafeStop: (price: string) => void;
}) {
  const bodyId = useId();
  const past = view.pastLiquidation;
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={onToggle}
        className="flex min-h-11 w-full items-center justify-between gap-2 text-left text-[12px]"
      >
        <span className="text-dim">Take profit / Stop loss</span>
        <span className="text-faint">{open ? "Hide" : "Optional"}</span>
      </button>
      {open && (
        <div id={bodyId} className="bg-surface-raised rounded-tile flex flex-col gap-3 p-2">
          {TRIGGER_KINDS.map((kind) => {
            const field = view.fields[kind];
            const line = outcomeLine(field, quoteUnit);
            const name = TRIGGER_NAME[kind];
            const invalid = field.message !== null;
            const errorId = `${bodyId}-${kind}-error`;
            const describedBy = invalid ? errorId : undefined;
            return (
              <div key={kind}>
                <label className="text-faint text-[12px]" htmlFor={FIELD_ID[kind]}>
                  {name}
                  {quoteUnit && ` (${quoteUnit})`}
                </label>
                <div className="mt-1.5 grid grid-cols-[minmax(0,1fr)_minmax(0,6.5rem)] gap-2">
                  <input
                    id={FIELD_ID[kind]}
                    className={`${input} tnum`}
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="Price"
                    aria-invalid={invalid}
                    aria-describedby={describedBy}
                    value={field.priceText}
                    onChange={(event) => onChange(kind, "price", event.target.value)}
                  />
                  <div className="relative">
                    <input
                      aria-label={`${name} percent from your entry`}
                      className={`${input} tnum pr-7`}
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder="0"
                      aria-invalid={invalid}
                      aria-describedby={describedBy}
                      value={field.percentText}
                      onChange={(event) => onChange(kind, "percent", event.target.value)}
                    />
                    <span className="text-faint pointer-events-none absolute inset-y-0 right-3 flex items-center text-[12px]">
                      %
                    </span>
                  </div>
                </div>
                {field.message ? (
                  <p id={errorId} role="alert" className="text-danger mt-1 text-[12px]">
                    {field.message}
                  </p>
                ) : (
                  line && <p className="text-dim tnum mt-1 text-[12px]">{line}</p>
                )}
              </div>
            );
          })}

          {past && (
            <div role="status" className="text-warning text-[12px]">
              <p>
                Your stop loss is too close to the price where you would be liquidated. The position
                could be liquidated before the stop closes it.
              </p>
              {past.suggested ? (
                <button
                  type="button"
                  className={`${btnGhost} tnum mt-1.5 h-8 min-h-8 px-3 text-[12px]`}
                  onClick={() => onUseSafeStop(past.suggested ?? "")}
                >
                  {`Use ${formatDecimal(past.suggested, shownDecimals)} ${quoteUnit}`.trim()}
                </button>
              ) : (
                <p className="mt-1">Try a smaller size so a stop loss can sit before that price.</p>
              )}
            </div>
          )}

          <div>
            <label className="text-dim flex min-h-8 items-center gap-2 text-[12px]">
              <input
                type="checkbox"
                role="switch"
                checked={protect}
                onChange={(event) => onProtectChange(event.target.checked)}
              />
              Protect me
            </label>
            <p className="text-faint text-[11px]">
              {protect && view.protectPrice === null
                ? "No safe stop loss fits at this size, so none was added."
                : `Adds a ${long ? "stop loss below" : "stop loss above"} your entry, a safe distance before the price where you would be liquidated. You can change it.`}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
