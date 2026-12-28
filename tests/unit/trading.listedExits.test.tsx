import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { EXIT_KIND, EXIT_VIEW_FLAG, EXIT_VIEW_STATE } from "@noirwire/orderbook";
import type { PositionTriggerControls } from "@/components/hooks/usePositionTriggers";
import { TriggerRow } from "@/components/PositionTriggers";
import { exitFactsOf, type ExitLine } from "@/lib/rollup/sdkNext";
import { listedCounts, listedLocal, listedStatuses } from "@/lib/trading/listedExits";
import { describeSaveScope } from "@/lib/trading/triggers";
import type { LocalTrigger, LocalTriggers } from "@/lib/trading/triggerStore";
import type { ListedExit, ListedExits, Position } from "@/lib/trading/types";
import { solPerp } from "./support/marketFixtures";

const NOW = 1_800_000_000_000;
const SOL = solPerp({ markPriceUpdatedAtMs: NOW });
const POSITION: Position = { market: SOL.id, size: "3.000", entryPrice: "180.20" };

const line = (over: Partial<ExitLine> = {}): ExitLine => ({
  kind: EXIT_KIND.stopLoss,
  state: EXIT_VIEW_STATE.armed,
  flags: EXIT_VIEW_FLAG.whole,
  shareBps: 0,
  trigger: 140_000n,
  worst: 138_600n,
  expiry: 0n,
  parentSeq: 0n,
  lots: 0,
  executed: 0,
  armed: 0,
  cum: 0,
  handle: 21n,
  ...over,
});

describe("an exit as the exchange lists it", () => {
  it("reads one set on its own for the whole position", () => {
    expect(exitFactsOf(line())).toEqual({
      handle: 21n,
      kind: "stopLoss",
      trigger: 140_000n,
      worst: 138_600n,
      lots: null,
      fromOrder: false,
      state: "armed",
      unfillable: false,
      blocked: false,
    });
  });

  it("reads one an order carries by the lots it would close now, and its marks", () => {
    const facts = exitFactsOf(
      line({
        kind: EXIT_KIND.takeProfit,
        state: EXIT_VIEW_STATE.retry,
        flags: EXIT_VIEW_FLAG.unfillable | EXIT_VIEW_FLAG.blocked,
        shareBps: 4_000,
        parentSeq: 9n,
        armed: 400,
      }),
    );
    expect(facts).toMatchObject({
      kind: "takeProfit",
      lots: 400n,
      fromOrder: true,
      state: "retry",
      unfillable: true,
      blocked: true,
    });
  });

  it("reads a fixed size as that size", () => {
    expect(exitFactsOf(line({ flags: 0, lots: 250, armed: 100 })).lots).toBe(250n);
  });
});

const exit = (over: Partial<ListedExit> = {}): ListedExit => ({
  id: "21",
  kind: "stopLoss",
  price: "140.00",
  size: null,
  slippageBps: 100,
  withOrder: false,
  state: "armed",
  ...over,
});

const READ_AT = NOW - 60_000;
const listed = (exits: ListedExit[], stale = false): ListedExits => ({
  exits,
  readAtMs: READ_AT,
  ...(stale ? { stale: true as const } : {}),
});

const pending = (price: string, setAtMs: number): LocalTrigger => ({
  price,
  size: null,
  slippageBps: 100,
  long: true,
  setAtMs,
  layout: "next",
});

describe("what a position's listed exits come to for each kind", () => {
  it("takes each kind's status from its first exit, and gone when none is listed", () => {
    expect(listedStatuses(listed([exit({ state: "unfillable" })]))).toEqual({
      takeProfit: { state: "gone" },
      stopLoss: { state: "unfillable" },
      readAtMs: READ_AT,
    });
  });

  it("puts the position's own exit first, before one an order carries", () => {
    const own = exit({ id: "31", price: "135.00" });
    const local = listedLocal(listed([exit({ withOrder: true, state: "waiting" }), own]), {}, true);
    expect(local.stopLoss?.price).toBe("135.00");
  });

  it("keeps a stale list stale", () => {
    expect(listedStatuses(listed([exit()], true)).stale).toBe(true);
  });

  it("gives each kind's price, size and slippage as listed, read at the list's time", () => {
    expect(listedLocal(listed([exit({ size: "0.400", slippageBps: null })]), {}, false)).toEqual({
      stopLoss: {
        price: "140.00",
        size: "0.400",
        slippageBps: 100,
        long: false,
        setAtMs: READ_AT,
        layout: "next",
      },
    });
  });

  it("shows a price just set until a list read after it, then only what the list holds", () => {
    const justSet = pending("150.00", READ_AT + 1);
    expect(listedLocal(listed([]), { takeProfit: justSet }, true).takeProfit).toBe(justSet);
    expect(listedLocal(null, { takeProfit: justSet }, true).takeProfit).toBe(justSet);
    const before = pending("150.00", READ_AT - 1);
    expect(listedLocal(listed([]), { takeProfit: before }, true)).toEqual({});
  });

  it("counts the exits of each kind", () => {
    expect(
      listedCounts(listed([exit(), exit({ id: "11" }), exit({ kind: "takeProfit" })])),
    ).toEqual({ takeProfit: 1, stopLoss: 2 });
  });
});

function controlsFor(read: ListedExits | null, local: LocalTriggers = {}): PositionTriggerControls {
  return {
    statusesFor: () => (read ? listedStatuses(read) : null),
    localFor: () => listedLocal(read, local, true),
    listedFor: () => read,
    clearedFor: () => [],
    forgetCleared: () => {},
    apply: async () => ({ done: [], failure: null }),
    refresh: () => {},
    notice: null,
    announce: () => {},
    dismissNotice: () => {},
    blocked: null,
  };
}

const row = (read: ListedExits | null, local?: LocalTriggers) =>
  renderToStaticMarkup(
    <TriggerRow
      position={POSITION}
      settings={SOL}
      controls={controlsFor(read, local)}
      onEdit={() => {}}
    />,
  );

describe("a position's exits read from the exchange", () => {
  it("shows every listed exit with its price, as the exchange holds it", () => {
    const html = row(
      listed([
        exit(),
        exit({ id: "31", kind: "takeProfit", price: "196.00" }),
        exit({ id: "11", kind: "takeProfit", price: "205.00", withOrder: true, state: "waiting" }),
      ]),
    );
    expect(html).toContain("140.00");
    expect(html).toContain("196.00");
    expect(html).toContain("205.00");
    expect(html.split("Active").length - 1).toBe(2);
    expect(html).toContain("Waits for its order to fill");
    expect(html).not.toContain("this device");
    expect(html).not.toContain("another device");
    expect(html).toContain("Edit TP/SL");
  });

  it("never shows an exit as active from a list that could not be read again", () => {
    const html = row(listed([exit()], true));
    expect(html).toContain("140.00");
    expect(html).not.toContain("Active");
    expect(html).toContain("Set, last checked");
  });

  it("shows one just set as being checked until the exchange lists it", () => {
    const html = row(listed([]), { takeProfit: pending("196.00", READ_AT + 1) });
    expect(html).toContain("196.00");
    expect(html).toContain("Checking");
    expect(html).not.toContain("Active");
  });

  it("says there is none when the list holds none", () => {
    expect(row(listed([]))).toContain("No take profit or stop loss");
    expect(row(null)).toContain("Checking take profit and stop loss");
  });
});

describe("what saving the editor touches when a kind has more than one exit", () => {
  it("says every exit of that kind becomes the one saved, or goes", () => {
    const exists = { takeProfit: true, stopLoss: true };
    const counts = { takeProfit: 3, stopLoss: 2 };
    expect(
      describeSaveScope({
        changes: [{ op: "set", kind: "takeProfit" }],
        exists,
        local: {},
        counts,
      }),
    ).toEqual(["Your 3 take profits become this one."]);
    expect(
      describeSaveScope({
        changes: [{ op: "cancel", kind: "stopLoss" }],
        exists,
        local: {},
        counts,
      }),
    ).toEqual(["Removing: stop loss.", "All 2 stop losses go."]);
  });
});
