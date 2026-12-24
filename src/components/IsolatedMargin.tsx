"use client";

import { useId, useState } from "react";
import { Dialog } from "@/components/ui/Dialog";
import { btnGhost, btnPrimary, input } from "@/components/ui/styles";
import { formatFixedPoint } from "@/lib/format";
import { fromFixedPoint, parseFixed } from "@/lib/trading/decimal";
import type { IsolatedPositionState, MarginAdapter } from "@/lib/trading/marginAdapter";
import {
  checkMarginAmount,
  isolatedLiquidation,
  lossLimitSentence,
  maxRemovableMargin,
  type IsolatedLiquidation,
  type MarginDirection,
} from "@/lib/trading/marginMode";

interface MarginTarget {
  /** The market's symbol, as the adapter knows it. */
  market: string;
  /** The market's name as shown to the trader. */
  name: string;
  position: IsolatedPositionState;
  mark: string | null;
  tickSize: string;
  priceDecimals: number;
  quoteSymbol: string;
  /** Funds the account has free, or null while unknown. */
  available: string | null;
}

/** The liquidation price in words, for the position row and the dialog's preview. */
export function liquidationWords(
  estimate: IsolatedLiquidation,
  priceDecimals: number,
  quoteSymbol: string,
): string {
  switch (estimate.kind) {
    case "price":
      return `${formatFixedPoint(estimate.price, priceDecimals, "down")} ${quoteSymbol}`.trim();
    case "none":
      return "None at this margin";
    case "now":
      return "Reached at the current price";
    default:
      return "Unavailable";
  }
}

/** The liquidation estimate for a position's own margin, with `extraMargin` added (negative to remove). */
export function positionLiquidation(
  target: Pick<MarginTarget, "position" | "mark" | "tickSize">,
  extraMargin: bigint,
): IsolatedLiquidation {
  const tick = parseFixed(target.tickSize);
  if (tick === null) return { kind: "unknown" };
  return isolatedLiquidation({
    position: target.position,
    mark: target.mark === null ? null : parseFixed(target.mark),
    tick,
    extraMargin,
  });
}

/** The body of the add or remove margin dialog: amount, new liquidation price, and the confirming button. */
export function MarginDialogBody({
  target,
  adapter,
  onDone,
  titleId,
}: {
  target: MarginTarget;
  adapter: MarginAdapter;
  onDone: () => void;
  titleId: string;
}) {
  const [direction, setDirection] = useState<MarginDirection>("add");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const { position, quoteSymbol } = target;

  const maxRemovable = target.mark === null ? null : maxRemovableMargin(position, target.mark);
  const available = target.available === null ? null : parseFixed(target.available);
  const checked = checkMarginAmount({ direction, text, maxRemovable, available });
  const extra =
    checked.kind === "ok" ? (direction === "add" ? checked.amount : -checked.amount) : 0n;
  const before = positionLiquidation(target, 0n);
  const after = positionLiquidation(target, extra);

  const confirm = () => {
    if (checked.kind !== "ok" || busy) return;
    setBusy(true);
    setFailure(null);
    const amount = fromFixedPoint(checked.amount, 9);
    const request =
      direction === "add"
        ? adapter.addMargin(target.market, amount)
        : adapter.removeMargin(target.market, amount);
    request
      .then((result) => {
        if (result.ok) onDone();
        else setFailure(result.reason);
      })
      .finally(() => setBusy(false));
  };

  return (
    <div className="flex flex-col gap-3">
      <h2 id={titleId} className="text-ink-strong text-[15px] font-medium">
        Margin for {target.name}
      </h2>
      <p className="text-dim text-[12px]">
        {lossLimitSentence("isolated", position.bucketMargin, quoteSymbol)}
      </p>
      <div
        className="bg-surface-raised border-line flex gap-0.5 rounded-full border p-0.5"
        role="group"
        aria-label="Add or remove"
      >
        {(["add", "remove"] as const).map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={direction === value}
            onClick={() => setDirection(value)}
            className={`h-8 flex-1 rounded-full text-[12px] font-medium ${
              direction === value ? "bg-ink-strong text-(--color-base)" : "text-dim hover:text-ink"
            }`}
          >
            {value === "add" ? "Add margin" : "Remove margin"}
          </button>
        ))}
      </div>
      <div>
        <label className="text-faint text-[12px]" htmlFor="margin-amount">
          Amount ({quoteSymbol})
        </label>
        <input
          id="margin-amount"
          data-initial-focus
          className={`${input} tnum mt-1.5 h-11`}
          inputMode="decimal"
          autoComplete="off"
          placeholder="0.00"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <p className="text-faint tnum mt-1 text-[11px]">
          {direction === "remove"
            ? maxRemovable === null
              ? "The most you can take out is unavailable without a price."
              : `You can take out up to ${formatFixedPoint(maxRemovable, 2, "down")} ${quoteSymbol}. The position keeps the margin it needs to stay open.`
            : available === null
              ? "Margin comes from your free funds."
              : `You have ${formatFixedPoint(available, 2, "down")} ${quoteSymbol} free.`}
        </p>
      </div>
      <dl className="tnum text-[13px]">
        <div className="flex justify-between gap-3">
          <dt className="text-faint">Liquidation now (est.)</dt>
          <dd className="text-ink">
            {liquidationWords(before, target.priceDecimals, quoteSymbol)}
          </dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-faint">Liquidation after (est.)</dt>
          <dd className="text-ink-strong">
            {checked.kind === "ok"
              ? liquidationWords(after, target.priceDecimals, quoteSymbol)
              : "Enter an amount"}
          </dd>
        </div>
      </dl>
      {checked.kind === "problem" && (
        <p role="alert" className="text-danger text-[12px]">
          {checked.text}
        </p>
      )}
      {failure && (
        <p role="alert" className="text-danger text-[12px]">
          {failure}
        </p>
      )}
      <div className="flex gap-2">
        <button type="button" className={`${btnGhost} flex-1 text-[12px]`} onClick={onDone}>
          Cancel
        </button>
        <button
          type="button"
          className={`${btnPrimary} flex-1 text-[12px]`}
          disabled={checked.kind !== "ok" || busy}
          onClick={confirm}
        >
          {busy ? "Working…" : direction === "add" ? "Add margin" : "Remove margin"}
        </button>
      </div>
    </div>
  );
}

/**
 * An isolated position's margin line: its own margin, what that limits a
 * loss to, and the way into the add or remove dialog.
 */
export function IsolatedMarginLine({
  target,
  adapter,
}: {
  target: MarginTarget;
  adapter: MarginAdapter;
}) {
  const [open, setOpen] = useState(false);
  const titleId = useId();
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px]">
      <span className="bg-surface border-line rounded-tile text-dim border px-2 py-0.5">
        Isolated
      </span>
      <span className="text-dim tnum">
        {lossLimitSentence("isolated", target.position.bucketMargin, target.quoteSymbol)}
      </span>
      <button
        type="button"
        className="text-faint hover:text-ink relative ml-auto text-[11px] underline before:absolute before:-inset-x-2 before:-inset-y-[14px]"
        onClick={() => setOpen(true)}
      >
        Add or remove margin
      </button>
      {open && (
        <Dialog name={{ titleId }} onDismiss={() => setOpen(false)}>
          <MarginDialogBody
            target={target}
            adapter={adapter}
            titleId={titleId}
            onDone={() => setOpen(false)}
          />
        </Dialog>
      )}
    </div>
  );
}
