import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { EXIT_KIND, EXIT_VIEW_FLAG, EXIT_VIEW_STATE } from "@noirwire/orderbook";
import { AccountDock } from "@/components/AccountDock";
import {
  usePositionTriggers,
  type PositionTriggerControls,
} from "@/components/hooks/usePositionTriggers";
import { TriggerNotice, TriggerRow } from "@/components/PositionTriggers";
import { exitFactsOf, type ExitLine } from "@/lib/rollup/sdkNext";
import {
  filledExitLines,
  listedCounts,
  listedLocal,
  listedStatuses,
} from "@/lib/trading/listedExits";
import type { OwnFillRecord } from "@/lib/trading/tags";
import { describeSaveScope } from "@/lib/trading/triggers";
import type { LocalTrigger, LocalTriggers } from "@/lib/trading/triggerStore";
import type { FilledExit, ListedExit, ListedExits, Position } from "@/lib/trading/types";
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
      orderShareBps: null,
      state: "armed",
      unfillable: false,
      blocked: false,
    });
  });

  it("reads the share of its order's fills one an order carries will close", () => {
    const facts = exitFactsOf(
      line({ state: EXIT_VIEW_STATE.waiting, flags: 0, shareBps: 4_000, parentSeq: 9n }),
    );
    expect(facts).toMatchObject({ lots: 0n, fromOrder: true, orderShareBps: 4_000 });
    expect(exitFactsOf(line({ shareBps: 0, parentSeq: 9n })).orderShareBps).toBeNull();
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

  it("starts the editor at the position's size for an exit whose order has filled nothing yet", () => {
    const carried = exit({
      size: "0.000",
      withOrder: true,
      state: "waiting",
      orderShareBps: 4_000,
    });
    expect(listedLocal(listed([carried]), {}, true, "3.000").stopLoss?.size).toBe("3.000");
    expect(listedLocal(listed([exit({ size: "0.400" })]), {}, true, "3.000").stopLoss?.size).toBe(
      "0.400",
    );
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

  it("says what an exit whose order has filled nothing yet will cover once it does", () => {
    const html = row(
      listed([
        exit({ size: "0.000", withOrder: true, state: "waiting", orderShareBps: 4_000 }),
        exit({
          id: "12",
          kind: "takeProfit",
          price: "205.00",
          size: "0.000",
          withOrder: true,
          state: "waiting",
          orderShareBps: 10_000,
        }),
      ]),
    );
    expect(html).toContain("Once its order fills, it covers 40% of what that order fills.");
    expect(html).toContain("Once its order fills, it covers all of what that order fills.");
    expect(html).not.toContain("0.000");
  });

  it("starts the editor at the position's size, not the nothing that exit covers yet", () => {
    const short: Position = { ...POSITION, size: "-3.000" };
    const carried = exit({
      size: "0.000",
      withOrder: true,
      state: "waiting",
      orderShareBps: 4_000,
    });
    function EditorStart() {
      const controls = usePositionTriggers({
        owner: "owner",
        live: true,
        accountLoaded: true,
        positions: { [SOL.id]: short },
        statuses: undefined,
        exits: { [SOL.id]: listed([carried]) },
        blocked: null,
        layout: "next",
        setTrigger: async () => ({ kind: "ok" }),
        cancelTrigger: async () => ({ kind: "ok" }),
        syncMarket: async () => true,
      });
      return <p>{controls?.localFor(SOL.id).stopLoss?.size}</p>;
    }
    expect(renderToStaticMarkup(<EditorStart />)).toBe("<p>3.000</p>");
  });

  it("says there is none when the list holds none", () => {
    expect(row(listed([]))).toContain("No take profit or stop loss");
    expect(row(null)).toContain("Checking take profit and stop loss");
  });
});

describe("an exit seen to fill", () => {
  const FILLED: FilledExit = {
    id: "NSOL-PERP:11",
    market: SOL.id,
    kind: "stopLoss",
    side: "sell",
    closed: "0.400",
    heldAtMs: READ_AT,
  };
  const fill = (over: Partial<OwnFillRecord> = {}): OwnFillRecord => ({
    sequence: 9,
    market: SOL.id,
    side: "sell",
    price: "139.80",
    size: "0.400",
    timestampMs: READ_AT + 1_000,
    role: "taker",
    tag: "aa",
    ...over,
  });

  it("says which exit filled and how much of the position it closed", () => {
    expect(filledExitLines(FILLED, [])).toEqual([
      "Stop loss filled.",
      "It closed 0.400 of your position.",
    ]);
    expect(filledExitLines({ ...FILLED, kind: "takeProfit" }, [])[0]).toBe("Take profit filled.");
  });

  it("gives the price only when the fills feed holds its fills", () => {
    expect(filledExitLines(FILLED, [fill()])[1]).toBe(
      "It closed 0.400 of your position at 139.80.",
    );
    const others = [
      fill({ timestampMs: READ_AT - 1 }),
      fill({ side: "buy" }),
      fill({ market: "NBTC-PERP" }),
    ];
    expect(filledExitLines(FILLED, others)[1]).toBe("It closed 0.400 of your position.");
  });

  it("gives the average price over more than one fill", () => {
    const fills = [
      fill({ price: "139.80", size: "0.100" }),
      fill({ sequence: 10, price: "139.60", size: "0.300" }),
    ];
    expect(filledExitLines(FILLED, fills)[1]).toBe(
      "It closed 0.400 of your position at an average of 139.65.",
    );
  });

  it("shows it in the take profit and stop loss notice as soon as it is seen", () => {
    function Notice() {
      const controls = usePositionTriggers({
        owner: "owner",
        live: true,
        accountLoaded: true,
        positions: {},
        statuses: undefined,
        exits: {},
        filled: [FILLED],
        fills: [fill()],
        blocked: null,
        layout: "next",
        setTrigger: async () => ({ kind: "ok" }),
        cancelTrigger: async () => ({ kind: "ok" }),
        syncMarket: async () => true,
      });
      return controls ? <TriggerNotice controls={controls} /> : null;
    }
    const html = renderToStaticMarkup(<Notice />);
    expect(html).toContain("Stop loss filled.");
    expect(html).toContain("It closed 0.400 of your position at 139.80.");
  });

  it("still shows the notice when the fill closed the last position", () => {
    const notice = { market: SOL.id, lines: ["Stop loss filled."], failure: null };
    const html = renderToStaticMarkup(
      <AccountDock
        tab="positions"
        onTabChange={() => {}}
        positions={[]}
        openOrders={[]}
        ownFills={[]}
        balances={[]}
        collateral={null}
        marketSettings={(id) => (id === SOL.id ? SOL : undefined)}
        marksByMarket={{}}
        now={NOW}
        hasWallet
        quoteSymbol="USDC"
        onTransfer={null}
        onClosePosition={() => {}}
        onReducePosition={() => {}}
        onCancelOrder={null}
        cancellingOrderIds={new Set()}
        triggers={{ ...controlsFor(null), notice }}
      />,
    );
    expect(html).toContain("Stop loss filled.");
    expect(html).toContain("No positions yet");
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
