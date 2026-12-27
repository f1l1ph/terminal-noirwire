"use client";

import { useId, useState } from "react";
import { formatFixedPoint } from "@/lib/format";
import {
  canAddExit,
  ladderRoom,
  MAX_EXITS_PER_POSITION,
  type ExitCapability,
  type ExitListView,
  type ExitRow,
  type ExitRowSize,
  type ExitRowView,
} from "@/lib/trading/exitList";
import { TRIGGER_NAME } from "@/lib/trading/triggers";
import type { TriggerKind } from "@/lib/trading/types";
import { btnGhost, input } from "@/components/ui/styles";

const SMALL_BUTTON = `${btnGhost} h-8 min-h-8 px-3 text-[12px] max-[899px]:h-11 max-[899px]:min-h-11`;
const FIELD = `${input} max-[899px]:min-h-11`;
const MIN_LADDER_STEPS = 2;

function signed(amount: bigint, quoteUnit: string): string {
  const gain = amount >= 0n;
  const text = formatFixedPoint(gain ? amount : -amount, 2, gain ? "down" : "up");
  return `${gain ? "+" : "-"}${text} ${quoteUnit}`.trim();
}

function counted(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Why nothing more can be added: the most exits an order can carry, by kind where the kinds bind. */
function exitLimitText(capability: ExitCapability): string {
  const takeProfits = Math.min(capability.takeProfits, MAX_EXITS_PER_POSITION);
  const stopLosses = Math.min(capability.stopLosses, MAX_EXITS_PER_POSITION);
  if (takeProfits + stopLosses > MAX_EXITS_PER_POSITION) {
    return `An order can carry at most ${MAX_EXITS_PER_POSITION} take profits and stop losses.`;
  }
  return `An order can carry at most ${counted(takeProfits, "take profit", "take profits")} and ${counted(stopLosses, "stop loss", "stop losses")}.`;
}

function RowOutcome({ view, quoteUnit }: { view: ExitRowView; quoteUnit: string }) {
  if (view.outcome === null) return null;
  const gain = view.outcome >= 0n;
  return (
    <span>{`${gain ? "Estimated profit" : "Estimated loss"} ${signed(view.outcome, quoteUnit)}`}</span>
  );
}

function ExitRowFields({
  idPrefix,
  view,
  row,
  quoteUnit,
  onPrice,
  onSize,
  onRemove,
}: {
  idPrefix: string;
  view: ExitRowView;
  row: ExitRow;
  quoteUnit: string;
  onPrice: (source: "price" | "percent", text: string) => void;
  onSize: (size: ExitRowSize) => void;
  onRemove: () => void;
}) {
  const invalid = view.message !== null;
  const errorId = `${idPrefix}-error`;
  const describedBy = invalid ? errorId : undefined;
  return (
    <div role="group" aria-label={view.name} className="flex flex-col gap-1.5">
      <div className="flex min-h-8 items-center justify-between gap-2">
        <span className="text-dim text-[12px]">
          {view.name}
          {quoteUnit && ` (${quoteUnit})`}
        </span>
        <button
          type="button"
          className={SMALL_BUTTON}
          aria-label={`Remove ${view.name.toLowerCase()}`}
          onClick={onRemove}
        >
          Remove
        </button>
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,6.5rem)] gap-2">
        <input
          className={`${FIELD} tnum`}
          inputMode="decimal"
          autoComplete="off"
          placeholder="Price"
          aria-label={`${view.name} price`}
          aria-invalid={invalid}
          aria-describedby={describedBy}
          value={view.priceText}
          onChange={(event) => onPrice("price", event.target.value)}
        />
        <div className="relative">
          <input
            aria-label={`${view.name} percent from your entry`}
            className={`${FIELD} tnum pr-7`}
            inputMode="decimal"
            autoComplete="off"
            placeholder="0"
            aria-invalid={invalid}
            aria-describedby={describedBy}
            value={view.percentText}
            onChange={(event) => onPrice("percent", event.target.value)}
          />
          <span className="text-faint pointer-events-none absolute inset-y-0 right-3 flex items-center text-[12px]">
            %
          </span>
        </div>
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2">
        <select
          className={`${FIELD} ${row.size.mode === "whole" ? "col-span-2" : ""}`}
          aria-label={`${view.name} size`}
          value={row.size.mode}
          onChange={(event) =>
            onSize(
              event.target.value === "amount" ? { mode: "amount", text: "" } : { mode: "whole" },
            )
          }
        >
          <option value="whole">Whole order</option>
          <option value="amount">Amount</option>
        </select>
        {row.size.mode === "amount" && (
          <input
            className={`${FIELD} tnum`}
            inputMode="decimal"
            autoComplete="off"
            placeholder="Amount"
            aria-label={`${view.name} amount`}
            aria-invalid={invalid}
            aria-describedby={describedBy}
            value={row.size.text}
            onChange={(event) => onSize({ mode: "amount", text: event.target.value })}
          />
        )}
      </div>
      {view.message ? (
        <p id={errorId} role="alert" className="text-danger text-[12px]">
          {view.message}
        </p>
      ) : (
        <div className="text-dim tnum flex flex-col text-[12px]">
          {view.summary && <span>{view.summary}</span>}
          <RowOutcome view={view} quoteUnit={quoteUnit} />
        </div>
      )}
      {!view.guaranteed && (
        <p className="text-faint text-[11px]">Set only if the market has room for it.</p>
      )}
    </div>
  );
}

function Ladder({
  room,
  onLadder,
}: {
  room: number;
  onLadder: (from: string, to: string, steps: number) => boolean;
}) {
  const id = useId();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [steps, setSteps] = useState(3);
  const [failed, setFailed] = useState(false);
  const maxSteps = Math.max(MIN_LADDER_STEPS, room);
  const choices = Array.from(
    { length: maxSteps - MIN_LADDER_STEPS + 1 },
    (_, i) => i + MIN_LADDER_STEPS,
  );
  const chosen = Math.min(steps, maxSteps);
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-faint text-[12px]">Take profit ladder</p>
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2">
        <input
          className={`${FIELD} tnum`}
          inputMode="decimal"
          autoComplete="off"
          placeholder="First price"
          aria-label="Ladder first price"
          value={from}
          onChange={(event) => setFrom(event.target.value)}
        />
        <input
          className={`${FIELD} tnum`}
          inputMode="decimal"
          autoComplete="off"
          placeholder="Last price"
          aria-label="Ladder last price"
          value={to}
          onChange={(event) => setTo(event.target.value)}
        />
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2">
        <select
          className={FIELD}
          aria-label="Ladder steps"
          value={chosen}
          onChange={(event) => setSteps(Number(event.target.value))}
        >
          {choices.map((count) => (
            <option key={count} value={count}>
              {`${count} equal steps`}
            </option>
          ))}
        </select>
        <button
          type="button"
          className={SMALL_BUTTON}
          aria-describedby={failed ? `${id}-failed` : undefined}
          onClick={() => setFailed(!onLadder(from, to, chosen))}
        >
          Spread evenly
        </button>
      </div>
      {failed && (
        <p id={`${id}-failed`} role="alert" className="text-danger text-[12px]">
          Enter two different prices above zero. Each step closes an equal share of the order.
        </p>
      )}
    </div>
  );
}

/**
 * The take profits and stop losses of a ticket when the exchange takes more
 * than one of a kind: a row for each, added up to the limit, with a helper
 * that spreads take profits evenly. Collapsed until opened, like the single
 * pair of exits it stands in for.
 */
export function TicketExitList({
  open,
  onToggle,
  rows,
  view,
  capability,
  quoteUnit,
  onPrice,
  onSize,
  onRemove,
  onAdd,
  onLadder,
}: {
  open: boolean;
  onToggle: () => void;
  rows: readonly ExitRow[];
  view: ExitListView;
  capability: ExitCapability;
  quoteUnit: string;
  onPrice: (id: string, source: "price" | "percent", text: string) => void;
  onSize: (id: string, size: ExitRowSize) => void;
  onRemove: (id: string) => void;
  onAdd: (kind: TriggerKind) => void;
  onLadder: (from: string, to: string, steps: number) => boolean;
}) {
  const bodyId = useId();
  const listFull =
    !canAddExit(rows, "takeProfit", capability) && !canAddExit(rows, "stopLoss", capability);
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
          <p className="text-faint text-[11px]">
            These close only what this order opens. For a position you already hold, set them in
            Positions.
          </p>
          {rows.map((row, index) => {
            const rowView = view.rows[index];
            if (!rowView) return null;
            return (
              <ExitRowFields
                key={row.id}
                idPrefix={`${bodyId}-${row.id}`}
                view={rowView}
                row={row}
                quoteUnit={quoteUnit}
                onPrice={(source, text) => onPrice(row.id, source, text)}
                onSize={(size) => onSize(row.id, size)}
                onRemove={() => onRemove(row.id)}
              />
            );
          })}

          <div className="flex flex-wrap gap-2">
            {(["takeProfit", "stopLoss"] as const).map((kind) => (
              <button
                key={kind}
                type="button"
                className={SMALL_BUTTON}
                disabled={!canAddExit(rows, kind, capability)}
                onClick={() => onAdd(kind)}
              >
                {`Add ${TRIGGER_NAME[kind].toLowerCase()}`}
              </button>
            ))}
          </div>
          {listFull && <p className="text-faint text-[11px]">{exitLimitText(capability)}</p>}

          {capability.takeProfits >= MIN_LADDER_STEPS && (
            <Ladder room={ladderRoom(rows, capability)} onLadder={onLadder} />
          )}

          {view.totalProfit !== null && (
            <p className="text-dim tnum text-[12px]">
              {`If every take profit fills in order: ${signed(view.totalProfit, quoteUnit)} (est.)`}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
