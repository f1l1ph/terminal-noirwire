import { fromFixedPoint, parseFixed } from "./decimal";
import type { OwnFillRecord } from "./tags";
import {
  DEFAULT_TRIGGER_SLIPPAGE_BPS,
  describeTriggerLine,
  TRIGGER_KINDS,
  TRIGGER_NAME,
  type TriggerLine,
} from "./triggers";
import type { LocalTriggers } from "./triggerStore";
import type { FilledExit, ListedExit, ListedExits, TriggerKind, TriggerStatuses } from "./types";

/** The exit of `kind` the editor starts from: the position's own, else the first one an order carries. */
function shownExit(listed: ListedExits, kind: TriggerKind): ListedExit | undefined {
  const ofKind = listed.exits.filter((exit) => exit.kind === kind);
  return ofKind.find((exit) => !exit.withOrder) ?? ofKind[0];
}

/** Each kind's status as the list states it, gone when the list holds none of that kind. */
export function listedStatuses(listed: ListedExits): TriggerStatuses {
  return {
    takeProfit: { state: shownExit(listed, "takeProfit")?.state ?? "gone" },
    stopLoss: { state: shownExit(listed, "stopLoss")?.state ?? "gone" },
    readAtMs: listed.readAtMs,
    ...(listed.stale ? { stale: true } : {}),
  };
}

const WHOLE_ORDER_BPS = 10_000;

/** What an exit set with an order that has filled nothing yet will cover once it does. */
function coverOnceFilled(shareBps: number): string {
  const share = shareBps >= WHOLE_ORDER_BPS ? "all" : `${shareBps / 100}%`;
  return `Once its order fills, it covers ${share} of what that order fills.`;
}

/** The kinds in `local` set after the list was read, which it cannot show yet. */
export function pendingKinds(listed: ListedExits | null, local: LocalTriggers): TriggerKind[] {
  return TRIGGER_KINDS.filter((kind) => {
    const entry = local[kind];
    return entry !== undefined && (listed === null || entry.setAtMs > listed.readAtMs);
  });
}

/**
 * Each kind's price, size and slippage as the list shows them. A price set on
 * this page after the list was read stands in until a list read after it,
 * which alone decides from then on: one it does not hold is gone. An exit
 * whose order has filled nothing yet covers nothing yet, so it starts from
 * `positionSize`, the position's own size without its sign, when given.
 */
export function listedLocal(
  listed: ListedExits | null,
  pending: LocalTriggers,
  long: boolean,
  positionSize?: string,
): LocalTriggers {
  const local: LocalTriggers = {};
  const waiting = pendingKinds(listed, pending);
  for (const kind of TRIGGER_KINDS) {
    if (waiting.includes(kind)) {
      local[kind] = pending[kind];
      continue;
    }
    const exit = listed && shownExit(listed, kind);
    if (!listed || !exit) continue;
    const coversNothingYet = exit.orderShareBps !== undefined && positionSize !== undefined;
    local[kind] = {
      price: exit.price,
      size: coversNothingYet ? positionSize : exit.size,
      slippageBps: exit.slippageBps ?? DEFAULT_TRIGGER_SLIPPAGE_BPS,
      long,
      setAtMs: listed.readAtMs,
      layout: "next",
    };
  }
  return local;
}

/**
 * One line for every exit the list holds, then one for each price set on this
 * page that it cannot show yet. A stale list is never shown as live, and a
 * price not yet listed is only ever being checked.
 */
export function listedLines(params: {
  listed: ListedExits | null;
  local: LocalTriggers;
  long: boolean;
  formatTime: (ms: number) => string;
  formatCheckTime: (ms: number) => string;
}): TriggerLine[] {
  const { listed, local, long, formatTime, formatCheckTime } = params;
  const readAtMs = listed?.readAtMs ?? null;
  const shown = (listed?.exits ?? []).map((exit) => {
    const line = describeTriggerLine({
      kind: exit.kind,
      chain: { state: exit.state },
      readAtMs,
      local: {
        price: exit.price,
        size: exit.size,
        slippageBps: exit.slippageBps ?? DEFAULT_TRIGGER_SLIPPAGE_BPS,
        long,
        setAtMs: readAtMs ?? 0,
      },
      formatTime,
      formatCheckTime,
      stale: listed?.stale === true,
    });
    return line && exit.state === "waiting" && exit.orderShareBps !== undefined && line.explain
      ? { ...line, explain: coverOnceFilled(exit.orderShareBps) }
      : line;
  });
  const waiting = pendingKinds(listed, local).map((kind) =>
    describeTriggerLine({
      kind,
      chain: listed ? { state: "gone" } : null,
      readAtMs,
      local: local[kind],
      formatTime,
      formatCheckTime,
    }),
  );
  return [...shown, ...waiting].filter((line): line is TriggerLine => line !== null);
}

export function listedCounts(listed: ListedExits | null): Record<TriggerKind, number> {
  const count = (kind: TriggerKind) =>
    listed?.exits.filter((exit) => exit.kind === kind).length ?? 0;
  return { takeProfit: count("takeProfit"), stopLoss: count("stopLoss") };
}

/** The size-weighted price of `fills`, to the first one's decimals; null when a figure cannot be read. */
function averagePrice(fills: readonly OwnFillRecord[]): string | null {
  let notional = 0n;
  let size = 0n;
  for (const fill of fills) {
    const price = parseFixed(fill.price);
    const filled = parseFixed(fill.size);
    if (price === null || filled === null) return null;
    notional += price * filled;
    size += filled;
  }
  if (size === 0n) return null;
  const decimals = fills[0].price.split(".")[1]?.length ?? 0;
  return fromFixedPoint(notional / size, decimals);
}

/**
 * What to say once an exit is seen to fill: which one, and how much of the
 * position it closed, as the position reads. The price is said only when the
 * fills feed holds its fills: this trader's fills on the market, on the side
 * that closes, from the list that still held it on.
 */
export function filledExitLines(filled: FilledExit, fills: readonly OwnFillRecord[]): string[] {
  const own = fills.filter(
    (fill) =>
      fill.market === filled.market &&
      fill.side === filled.side &&
      fill.timestampMs >= filled.heldAtMs,
  );
  const price = own.length > 0 ? averagePrice(own) : null;
  const at = price === null ? "" : own.length === 1 ? ` at ${price}` : ` at an average of ${price}`;
  return [
    `${TRIGGER_NAME[filled.kind]} filled.`,
    `It closed ${filled.closed} of your position${at}.`,
  ];
}
