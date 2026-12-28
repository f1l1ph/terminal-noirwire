import {
  DEFAULT_TRIGGER_SLIPPAGE_BPS,
  describeTriggerLine,
  TRIGGER_KINDS,
  type TriggerLine,
} from "./triggers";
import type { LocalTriggers } from "./triggerStore";
import type { ListedExit, ListedExits, TriggerKind, TriggerStatuses } from "./types";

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
 * which alone decides from then on: one it does not hold is gone.
 */
export function listedLocal(
  listed: ListedExits | null,
  pending: LocalTriggers,
  long: boolean,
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
    local[kind] = {
      price: exit.price,
      size: exit.size,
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
  const shown = (listed?.exits ?? []).map((exit) =>
    describeTriggerLine({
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
    }),
  );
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
