"use client";

import { useId, useState } from "react";
import { Dialog } from "@/components/ui/Dialog";
import { UpgradePausedLine, useUpgradePaused } from "@/components/UpgradePause";
import { btnGhost, btnPrimary, input } from "@/components/ui/styles";
import { formatFixedPoint, UNAVAILABLE } from "@/lib/format";
import { marketDisplayName } from "@/lib/market-data/displayName";
import { fromFixedPoint, parseFixed } from "@/lib/trading/decimal";
import type {
  AdapterResult,
  IsolatedDebt,
  IsolatedPositionState,
  MarginAdapter,
} from "@/lib/trading/marginAdapter";
import type { LiquidationMove, RoomLevel } from "@/lib/trading/liquidationRoom";
import {
  checkMarginAmount,
  isolatedLeverage,
  isolatedLiquidation,
  isolatedMove,
  isolatedRoomLevel,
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
  /** The market's own initial margin in basis points, as its account states it; null while not read. */
  initialMarginBps: number | null;
  /** The base size of this market's resting buys and sells, which the position's margin backs too. */
  openBids: string;
  openAsks: string;
}

/** The most the dialog lets the trader take out: what the program allows at the mark, or null while it cannot be worked out. */
export function mostRemovable(
  target: Pick<MarginTarget, "position" | "mark" | "initialMarginBps" | "openBids" | "openAsks">,
): bigint | null {
  if (target.mark === null) return null;
  return maxRemovableMargin(target.position, target.mark, target.initialMarginBps, {
    openBids: target.openBids,
    openAsks: target.openAsks,
  });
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

/** An isolated position's own risk at the mark: the move to its liquidation, how close it stands, and its leverage. */
export function isolatedRisk(target: Pick<MarginTarget, "position" | "mark" | "tickSize">): {
  move: LiquidationMove;
  level: RoomLevel | null;
  leverage: number | null;
} {
  const tick = parseFixed(target.tickSize);
  const mark = target.mark === null ? null : parseFixed(target.mark);
  return {
    move:
      tick === null ? { kind: "unknown" } : isolatedMove({ position: target.position, mark, tick }),
    level: isolatedRoomLevel(target.position, mark),
    leverage: isolatedLeverage(target.position, mark),
  };
}

/** The line under the margin amount: what can be taken out, or what is free to add. */
export function marginAmountHint(params: {
  direction: MarginDirection;
  maxRemovable: bigint | null;
  available: bigint | null;
  quoteSymbol: string;
}): string {
  const { direction, maxRemovable, available, quoteSymbol } = params;
  if (direction === "remove") {
    if (maxRemovable === null) return "The most you can take out is unavailable without a price.";
    if (maxRemovable <= 0n) {
      return "Nothing can be taken out now. The position needs all of its margin to stay open.";
    }
    return `You can take out up to ${formatFixedPoint(maxRemovable, 2, "down")} ${quoteSymbol}. The position keeps the margin it needs to stay open.`;
  }
  return available === null
    ? "Margin comes from your free funds."
    : `You have ${formatFixedPoint(available, 2, "down")} ${quoteSymbol} free.`;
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
  const upgradePaused = useUpgradePaused();
  const { position, quoteSymbol } = target;

  const maxRemovable = mostRemovable(target);
  const available = target.available === null ? null : parseFixed(target.available);
  const checked = checkMarginAmount({ direction, text, maxRemovable, available });
  const extra =
    checked.kind === "ok" ? (direction === "add" ? checked.amount : -checked.amount) : 0n;
  const before = positionLiquidation(target, 0n);
  const after = positionLiquidation(target, extra);

  const confirm = () => {
    if (checked.kind !== "ok" || busy || upgradePaused) return;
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
            className={`h-8 flex-1 rounded-full text-[12px] font-medium max-[899px]:h-11 ${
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
          {marginAmountHint({ direction, maxRemovable, available, quoteSymbol })}
        </p>
      </div>
      <dl className="tnum text-[13px]">
        <div className="flex justify-between gap-3">
          <dt className="text-faint">Liquidation price now (est.)</dt>
          <dd className="text-ink">
            {liquidationWords(before, target.priceDecimals, quoteSymbol)}
          </dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-faint">Liquidation price after (est.)</dt>
          <dd className="text-ink-strong">
            {checked.kind === "ok"
              ? liquidationWords(after, target.priceDecimals, quoteSymbol)
              : checked.kind === "empty"
                ? "Enter an amount"
                : UNAVAILABLE}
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
      <UpgradePausedLine />
      <div className="flex gap-2">
        <button type="button" className={`${btnGhost} flex-1 text-[12px]`} onClick={onDone}>
          Cancel
        </button>
        <button
          type="button"
          className={`${btnPrimary} flex-1 text-[12px]`}
          disabled={checked.kind !== "ok" || busy || upgradePaused}
          onClick={confirm}
        >
          {busy ? "Working…" : direction === "add" ? "Add margin" : "Remove margin"}
        </button>
      </div>
    </div>
  );
}

/** An amount owed, in full: two decimals, and more only where the amount has them. */
function owedText(owed: string): string {
  const atoms = parseFixed(owed);
  if (atoms === null) return owed;
  return formatFixedPoint(atoms, 6, "up").replace(/(\.\d\d\d*?)0+$/, "$1");
}

/** One market that owes money, and the button that moves exactly that much into it from free funds. */
export function BucketDebtRow({
  debt,
  adapter,
  quoteSymbol,
  disabled,
  busy,
  failure,
  onSent,
}: {
  debt: IsolatedDebt;
  adapter: MarginAdapter;
  quoteSymbol: string;
  disabled: boolean;
  busy: boolean;
  failure: string | null;
  onSent: (request: Promise<AdapterResult>) => void;
}) {
  const amount = `${owedText(debt.owed)} ${quoteSymbol}`.trim();
  const name = marketDisplayName(debt.market);
  return (
    <li className="bg-surface-raised border-line-subtle rounded-tile border p-3 text-[12px]">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-warning tnum">
          {name} owes {amount} from a closed position. Repaying takes it from your free funds.
        </span>
        <button
          type="button"
          aria-label={`Repay ${amount} owed on ${name}`}
          className={rowButton}
          disabled={disabled || busy}
          onClick={() => onSent(adapter.repayDebt(debt.market, debt.owed))}
        >
          {busy ? "Working…" : `Repay ${amount}`}
        </button>
      </div>
      {failure && (
        <p role="alert" className="text-danger mt-1">
          {failure}
        </p>
      )}
    </li>
  );
}

function BucketDebt({
  debt,
  adapter,
  quoteSymbol,
  failure,
  onFailure,
}: {
  debt: IsolatedDebt;
  adapter: MarginAdapter;
  quoteSymbol: string;
  failure: string | null;
  onFailure: (reason: string | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const upgradePaused = useUpgradePaused();
  return (
    <BucketDebtRow
      debt={debt}
      adapter={adapter}
      quoteSymbol={quoteSymbol}
      disabled={upgradePaused}
      busy={busy}
      failure={failure}
      onSent={(request) => {
        setBusy(true);
        onFailure(null);
        request
          .then((result) => {
            if (!result.ok) onFailure(result.reason);
          })
          .finally(() => setBusy(false));
      }}
    />
  );
}

/** Why a repayment did not go through, for the markets whose row has gone since. */
export function SettledDebtNotices({
  debts,
  failures,
}: {
  debts: IsolatedDebt[];
  failures: Record<string, string | null>;
}) {
  return Object.entries(failures).map(([market, reason]) =>
    reason && !debts.some((debt) => debt.market === market) ? (
      <li key={market} role="alert" className="text-danger text-[12px]">
        {marketDisplayName(market)}: {reason}
      </li>
    ) : null,
  );
}

/** Every isolated market that owes money with no position to show it on; nothing when none does. */
export function BucketDebts({
  adapter,
  quoteSymbol,
}: {
  adapter: MarginAdapter;
  quoteSymbol: string;
}) {
  const [failures, setFailures] = useState<Record<string, string | null>>({});
  const debts = adapter.debts();
  if (debts.length === 0 && !Object.values(failures).some(Boolean)) return null;
  return (
    <ul className="mb-2 flex flex-col gap-2">
      {debts.map((debt) => (
        <BucketDebt
          key={debt.market}
          debt={debt}
          adapter={adapter}
          quoteSymbol={quoteSymbol}
          failure={failures[debt.market] ?? null}
          onFailure={(reason) => setFailures((held) => ({ ...held, [debt.market]: reason }))}
        />
      ))}
      <SettledDebtNotices debts={debts} failures={failures} />
    </ul>
  );
}

const rowButton =
  "border-line text-ink hover:bg-surface-raised rounded-tile ml-auto min-h-8 border px-2.5 text-[12px] disabled:cursor-not-allowed disabled:opacity-40 max-[899px]:min-h-11";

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
  const upgradePaused = useUpgradePaused();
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
        aria-label={`Add or remove margin on ${target.name}`}
        className={rowButton}
        disabled={upgradePaused}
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
