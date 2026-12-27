import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { PositionTriggerControls } from "@/components/hooks/usePositionTriggers";
import { TriggerRow } from "@/components/PositionTriggers";
import type { ExchangeLayout } from "@/lib/rollup/layout";
import {
  exitsAfterUpgrade,
  loadTriggerBook,
  setLocalTrigger,
  type LocalTrigger,
  type LocalTriggers,
} from "@/lib/trading/triggerStore";
import { CLEARED_BY_UPGRADE } from "@/lib/trading/triggers";
import type { Position, TriggerStatuses } from "@/lib/trading/types";
import type { KeyValueStore } from "@/lib/wallet/index";
import { solPerp } from "./support/marketFixtures";

const NOW = 1_800_000_000_000;
const SOL = solPerp({ markPriceUpdatedAtMs: NOW });
const POSITION: Position = { market: SOL.id, size: "3.000", entryPrice: "180.20" };

const remembered = (price: string, layout?: ExchangeLayout): LocalTrigger => ({
  price,
  size: null,
  slippageBps: 100,
  long: true,
  setAtMs: NOW - 20 * 60_000,
  ...(layout ? { layout } : {}),
});

const ARMED: TriggerStatuses = {
  takeProfit: { state: "armed" },
  stopLoss: { state: "armed" },
  readAtMs: NOW - 4_000,
};

const GONE = { state: "gone" } as const;

describe("exits once the upgrade is counted", () => {
  const before: LocalTriggers = { takeProfit: remembered("196.00") };

  it("changes nothing on the current layout or one it could not read", () => {
    for (const layout of ["current", "unknown"] as const) {
      expect(exitsAfterUpgrade(before, ARMED, layout)).toEqual({
        local: before,
        statuses: ARMED,
        cleared: [],
      });
    }
  });

  it("clears every exit it remembers while the exchange moves, whatever it was last read as", () => {
    const after = exitsAfterUpgrade(
      { takeProfit: remembered("196.00"), stopLoss: remembered("172.00", "next") },
      { ...ARMED, takeProfit: GONE },
      "moving",
    );
    expect(after.cleared).toEqual(["takeProfit", "stopLoss"]);
    expect(after.local).toEqual({});
    expect(after.statuses).toEqual({ ...ARMED, takeProfit: GONE, stopLoss: GONE });
  });

  it("clears an exit reported live while the exchange moves even with no record here", () => {
    expect(exitsAfterUpgrade({}, ARMED, "moving").cleared).toEqual(["takeProfit", "stopLoss"]);
    expect(
      exitsAfterUpgrade({}, { ...ARMED, takeProfit: GONE, stopLoss: GONE }, "moving").cleared,
    ).toEqual([]);
  });

  it("on the next layout, clears what was set before the move and keeps what was set after", () => {
    const after = exitsAfterUpgrade(
      { takeProfit: remembered("196.00"), stopLoss: remembered("172.00", "next") },
      ARMED,
      "next",
    );
    expect(after.cleared).toEqual(["takeProfit"]);
    expect(after.local).toEqual({ stopLoss: remembered("172.00", "next") });
    expect(after.statuses).toEqual({ ...ARMED, takeProfit: GONE });
  });

  it("on the next layout, counts a record set on the current layout, or with the layout unread, as from before the move", () => {
    for (const layout of ["current", "unknown"] as const) {
      expect(
        exitsAfterUpgrade({ stopLoss: remembered("172.00", layout) }, null, "next").cleared,
      ).toEqual(["stopLoss"]);
    }
  });

  it("on the next layout, clears a status read before the move with no record of its own", () => {
    const after = exitsAfterUpgrade({ takeProfit: remembered("196.00", "next") }, ARMED, "next");
    expect(after.cleared).toEqual(["stopLoss"]);
    expect(after.statuses).toEqual({ ...ARMED, stopLoss: GONE });
  });

  it("keeps the layout a price was set on, so a reload still tells the two apart", () => {
    const map = new Map<string, string>();
    const store: KeyValueStore = {
      getItem: (key) => map.get(key) ?? null,
      setItem: (key, value) => void map.set(key, value),
      removeItem: (key) => void map.delete(key),
    };
    setLocalTrigger(store, "owner", SOL.id, "stopLoss", remembered("172.00", "next"));
    expect(loadTriggerBook(store, "owner")[SOL.id]?.stopLoss?.layout).toBe("next");
  });
});

function controlsFor(local: LocalTriggers, layout: ExchangeLayout): PositionTriggerControls {
  const after = exitsAfterUpgrade(local, ARMED, layout);
  return {
    statusesFor: () => after.statuses,
    localFor: () => after.local,
    clearedFor: () => after.cleared,
    forgetCleared: () => {},
    apply: async () => ({ done: [], failure: null }),
    refresh: () => {},
    notice: null,
    announce: () => {},
    dismissNotice: () => {},
    blocked: null,
  };
}

const row = (local: LocalTriggers, layout: ExchangeLayout) =>
  renderToStaticMarkup(
    <TriggerRow
      position={POSITION}
      settings={SOL}
      controls={controlsFor(local, layout)}
      onEdit={() => {}}
    />,
  );

describe("a position's exits after the upgrade", () => {
  const set = { takeProfit: remembered("196.00"), stopLoss: remembered("172.00") };

  it("are shown as active before the move", () => {
    expect(row(set, "current")).toContain("Active");
  });

  it("are never shown as active while the exchange moves: each is not set, cleared by the upgrade", () => {
    const html = row(set, "moving");
    expect(html).not.toContain("Active");
    expect(html).not.toContain("196.00");
    expect(html.split("Not set").length - 1).toBe(2);
    expect(html.split(CLEARED_BY_UPGRADE).length - 1).toBe(2);
    expect(html).toContain("Add TP/SL");
    expect(html).not.toContain("Edit TP/SL");
  });

  it("on the next layout, show one set before the move as cleared beside one set after it", () => {
    const html = row(
      { takeProfit: remembered("196.00"), stopLoss: remembered("172.00", "next") },
      "next",
    );
    expect(html.split("Active").length - 1).toBe(1);
    expect(html).toContain("172.00");
    expect(html).not.toContain("196.00");
    expect(html.split(CLEARED_BY_UPGRADE).length - 1).toBe(1);
  });
});
