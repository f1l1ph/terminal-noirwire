import { describe, expect, it } from "vitest";
import { LAYOUT_CHANGED_REASON } from "@/lib/rollup/layout";
import { loadExitHandles } from "@/lib/rollup/exitHandleStore";
import { NEXT_PROGRAM_ERROR } from "@/lib/rollup/nextRefusals";
import { describeTransferRefusal } from "@/lib/rollup/refusals";
import { TRIGGERS_NOT_LIVE_REASON } from "@/lib/rollup/triggerOutcome";
import { LAYOUT_WORD, NEXT_GATE, NEXT_RESULT_KIND, NextLayoutCalls } from "@/lib/rollup/sdkNext";
import { InstructionsV4 } from "@noirwire/orderbook";
import type { KeyValueStore } from "@/lib/wallet/index";
import {
  OutcomeUnknown,
  PACKAGE_PROGRAM_ID,
  RESULT_STATUS_CODE,
  TRIGGER_KIND_CODE,
  type OrderResult,
  type Placed,
} from "@/lib/rollup/sdk";
import type { TraderClientLike } from "@/lib/rollup/session";
import { FILL_LIMIT_REASON } from "@/lib/trading/fillLimit";
import type { NewOrderInput } from "@/lib/trading/types";
import {
  ALL_GATES,
  NEXT_PAGES,
  NEXT_WALLET,
  nextKeyCall,
  nextOrderInput,
  nextRead,
  nextResult,
  nextSetup,
  nextView,
  type SentResult,
} from "./support/nextLayoutFixtures";
import { programRefusal } from "./support/rollupFixtures";

const PLACE_KIND = 1;
const FILLED = 1;
const ORDER_ID = 77n;
const PROGRAM = PACKAGE_PROGRAM_ID.toBase58();
const keptHandles = (storage: KeyValueStore) =>
  loadExitHandles(storage, NEXT_WALLET.address, PROGRAM);
const POSITION_STOP = {
  kind: "stopLoss" as const,
  price: "140.00",
  worstPrice: "138.60",
  size: null,
};

const ORDER: NewOrderInput = {
  market: "NSOL-PERP",
  side: "buy",
  type: "market",
  price: "150.00",
  size: "1.000",
  exits: [
    { id: "tp", kind: "takeProfit", price: "160.00", worstPrice: null, size: null },
    { id: "sl", kind: "stopLoss", price: "140.00", worstPrice: null, size: "0.400" },
  ],
};

const keyCall = () => nextKeyCall({ clientOrderId: ORDER_ID });

const exitResult = (over: Partial<OrderResult>) =>
  nextResult({ clientOrderId: ORDER_ID, kind: NEXT_RESULT_KIND.setTrigger, ...over });

/** A placing client that records how long the order's instruction was, and answers with `written`, newest first. */
function placing(written: OrderResult[], place: Partial<OrderResult> = {}) {
  const sizes: number[] = [];
  const setup = nextSetup({
    client: {
      placeOrder: (async (_marketId, order) => {
        const sent = { ...order, secret: order.secret ?? new Uint8Array(16), expiry: 0n };
        sizes.push(setup.calls.placeOrder(keyCall(), sent).data.length);
        const result = nextResult({
          clientOrderId: ORDER_ID,
          kind: PLACE_KIND,
          status: FILLED,
          filled: 1_000n,
          ...place,
        });
        return {
          outcome: "placed",
          clientOrderId: ORDER_ID,
          result,
          secret: sent.secret,
          view: nextView(1_000n, 4, [...written, result]),
          sentAt: 0,
          resultAt: 1,
        } as unknown as Placed;
      }) as TraderClientLike["placeOrder"],
    },
  });
  return { ...setup, sizes };
}

describe("an order sent with exits on the next layout", () => {
  it("carries the exits in the order's own instruction and lets go of them after", async () => {
    const { rollup, calls, sizes } = placing([
      exitResult({ orderSeq: 12n }),
      exitResult({ orderSeq: 11n }),
    ]);
    await rollup.placeOrder(NEXT_WALLET, ORDER);
    const bare = calls.placeOrder(keyCall(), nextOrderInput()).data.length;
    expect(sizes[0]).toBeGreaterThan(bare);
    await rollup.placeOrder(NEXT_WALLET, { ...ORDER, exits: undefined });
    expect(sizes[1]).toBe(bare);
  });

  it("reports each exit as the exchange wrote it and keeps the handles of those set", async () => {
    const { rollup, calls, storage } = placing([
      exitResult({ status: RESULT_STATUS_CODE.refused, code: NEXT_PROGRAM_ERROR.exitInvalid }),
      exitResult({ orderSeq: 11n }),
    ]);
    const result = await rollup.placeOrder(NEXT_WALLET, ORDER);
    expect(result.status).toBe("filled");
    expect(result.exits?.travelled).toEqual(["tp", "sl"]);
    expect(Object.keys(result.exits?.refusals ?? {})).toEqual(["sl"]);
    expect(calls.exitHandles(0, "takeProfit")).toEqual([11n]);
    expect(calls.exitHandles(0, "stopLoss")).toEqual([]);
    expect(keptHandles(storage)).toEqual([
      { marketId: 0, kind: "takeProfit", handle: 11n, source: "order" },
    ]);
  });

  it("sends nothing when its take profits would close more than the order", async () => {
    const { rollup, sizes } = placing([]);
    const result = await rollup.placeOrder(NEXT_WALLET, {
      ...ORDER,
      exits: [
        { id: "a", kind: "takeProfit", price: "160.00", worstPrice: null, size: null },
        { id: "b", kind: "takeProfit", price: "170.00", worstPrice: null, size: null },
      ],
    });
    expect(result.status).toBe("rejected");
    expect(result.reason).toMatch(/take profits .*more than this order/i);
    expect(sizes).toEqual([]);
  });

  it("says an exit covers no lot of the order when the exchange set nothing for it", async () => {
    const { rollup } = placing([exitResult({ orderSeq: 0n }), exitResult({ orderSeq: 11n })]);
    const result = await rollup.placeOrder(NEXT_WALLET, ORDER);
    expect(result.exits?.refusals.sl).toMatch(/covers no whole lot of this order/);
  });

  it("marks an order that stopped at the most resting orders one order fills against", async () => {
    const { rollup } = placing([], {
      status: RESULT_STATUS_CODE.remainderCancelledStepLimit,
      filled: 400n,
      cancelled: 600n,
    });
    const result = await rollup.placeOrder(NEXT_WALLET, { ...ORDER, exits: undefined });
    expect(result).toMatchObject({ status: "partiallyFilled", endedAtFillLimit: true });
    expect(result.reason).toBe(FILL_LIMIT_REASON);
  });

  it("reads an order refused for its exits as refused, with no exit set", async () => {
    const { rollup, calls } = placing([], {
      status: RESULT_STATUS_CODE.refused,
      code: NEXT_PROGRAM_ERROR.exitOnClosingOrder,
      filled: 0n,
    });
    const result = await rollup.placeOrder(NEXT_WALLET, ORDER);
    expect(result.status).toBe("rejected");
    expect(result.exits).toBeUndefined();
    expect(calls.exitHandles(0, "takeProfit")).toEqual([]);
  });

  it("sends nothing while the program has exits switched off", async () => {
    const { rollup } = nextSetup({ gates: ALL_GATES & ~NEXT_GATE.attachedExits });
    const result = await rollup.placeOrder(NEXT_WALLET, ORDER);
    expect(result.status).toBe("rejected");
    expect(result.reason).toBe(TRIGGERS_NOT_LIVE_REASON);
  });

  it("sends nothing on a layout whose orders carry no exits", async () => {
    const { rollup, session } = nextSetup({ word: LAYOUT_WORD.current });
    delete session.next;
    const result = await rollup.placeOrder(NEXT_WALLET, ORDER);
    expect(result.status).toBe("rejected");
    expect(result.reason).toContain("Nothing was sent");
  });
});

describe("an exit set or removed on a position on the next layout", () => {
  const REQUEST = {
    kind: "takeProfit" as const,
    price: "160.00",
    worstPrice: "158.40",
    size: null,
  };

  it("keeps the handle a set answers with, and removes the oldest of its kind", async () => {
    const cancelled: number[] = [];
    const { rollup, calls, storage } = nextSetup({
      view: () => nextView(1_000n),
      client: {
        setTrigger: async () => nextResult({ orderSeq: 21n }),
        cancelTrigger: async (_marketId, kind) => {
          cancelled.push(kind);
          return nextResult();
        },
        syncView: async () => nextResult(),
      },
    });
    expect(await rollup.setTrigger(NEXT_WALLET, "NSOL-PERP", REQUEST)).toEqual({ kind: "ok" });
    expect(calls.exitHandles(0, "takeProfit")).toEqual([21n]);
    expect(keptHandles(storage)).toHaveLength(1);
    expect(await rollup.cancelTrigger(NEXT_WALLET, "NSOL-PERP", "takeProfit")).toEqual({
      kind: "ok",
    });
    expect(cancelled).toEqual([TRIGGER_KIND_CODE.takeProfit]);
    expect(calls.exitHandles(0, "takeProfit")).toEqual([]);
    expect(keptHandles(storage)).toEqual([]);
  });

  it("sends no removal for an exit this device holds no handle of", async () => {
    const { rollup } = nextSetup({
      view: () => nextView(1_000n),
      client: {
        cancelTrigger: async () => {
          throw new Error("must not be sent");
        },
      },
    });
    const result = await rollup.cancelTrigger(NEXT_WALLET, "NSOL-PERP", "stopLoss");
    expect(result.kind).toBe("refused");
    expect(JSON.stringify(result)).toContain("this device");
  });

  it("removes an exit this device set before a reload", async () => {
    const { rollup, calls, storage } = nextSetup({
      view: () => nextView(1_000n),
      client: { cancelTrigger: async () => nextResult(), syncView: async () => nextResult() },
    });
    storage.setItem(
      `noirwire-terminal-exit-handles:${NEXT_WALLET.address}`,
      JSON.stringify([{ marketId: 0, kind: "stopLoss", handle: "31" }]),
    );
    const result = await rollup.cancelTrigger(NEXT_WALLET, "NSOL-PERP", "stopLoss");
    expect(result).toEqual({ kind: "ok" });
    expect(calls.exitHandles(0, "stopLoss")).toEqual([]);
    expect(keptHandles(storage)).toEqual([]);
  });

  it("goes on to the next exit when one it holds is already gone, and says nothing is left", async () => {
    const removed: string[] = [];
    const setup = nextSetup({
      view: () => nextView(1_000n),
      client: {
        cancelTrigger: async (_marketId, kind) => {
          const data = Buffer.from(setup.calls.cancelTrigger(keyCall(), kind).data);
          const handle = data.readBigUInt64LE(data.length - 8);
          removed.push(String(handle));
          return handle === 21n
            ? nextResult({
                status: RESULT_STATUS_CODE.refused,
                code: NEXT_PROGRAM_ERROR.exitNotFound,
              })
            : nextResult();
        },
        syncView: async () => nextResult(),
      },
    });
    setup.calls.rememberExit(0, "stopLoss", 21n);
    setup.calls.rememberExit(0, "stopLoss", 22n);
    const result = await setup.rollup.cancelTrigger(NEXT_WALLET, "NSOL-PERP", "stopLoss");
    expect(result).toEqual({ kind: "ok" });
    expect(removed).toEqual(["21", "22"]);
    expect(setup.calls.exitHandles(0, "stopLoss")).toEqual([]);
  });

  it("lets go of the exits on a market once the account holds nothing there", async () => {
    const holds = { base: 1_000n };
    const setup = nextSetup({
      view: () => nextView(holds.base),
      client: {
        setTrigger: async () => nextResult({ orderSeq: 21n }),
        syncView: async () => nextResult(),
      },
    });
    const wallet = { ...NEXT_WALLET, address: setup.session.owner.publicKey.toBase58() };
    await setup.rollup.setTrigger(wallet, "NSOL-PERP", POSITION_STOP);
    setup.calls.rememberExit(0, "takeProfit", 11n, "order");
    await setup.rollup.fetchState(wallet);
    expect(setup.calls.exitHandles(0, "stopLoss")).toEqual([21n]);
    holds.base = 0n;
    await setup.rollup.fetchState(wallet);
    expect(setup.calls.exitHandles(0, "stopLoss")).toEqual([]);
    expect(setup.calls.exitHandles(0, "takeProfit")).toEqual([]);
    expect(loadExitHandles(setup.storage, wallet.address, PROGRAM)).toEqual([]);
  });

  it("keeps the exits on a market while a position may sit beyond the view's own slots", async () => {
    const setup = nextSetup({
      view: () => nextView(0n),
      next: { readView: async () => nextRead(nextView(0n), { pooledPositions: 1 }) },
    });
    setup.calls.rememberExit(0, "stopLoss", 21n);
    await setup.rollup.fetchState(NEXT_WALLET);
    expect(setup.calls.exitHandles(0, "stopLoss")).toEqual([21n]);
  });
});

describe("an exit changed on a position on the next layout", () => {
  const REQUEST = {
    kind: "stopLoss" as const,
    price: "140.00",
    worstPrice: "138.60",
    size: null,
    replaces: true,
  };

  /** A client whose sets answer with `handles` in turn, and whose removals report the handle each one names. */
  function editing(options: {
    handles: (bigint | "pending")[];
    removal?: (handle: bigint) => SentResult;
    settle?: Promise<OrderResult | null>;
  }) {
    const events: string[] = [];
    const answers = [...options.handles];
    const setup = nextSetup({
      view: () => nextView(1_000n),
      client: {
        setTrigger: async () => {
          const next = answers.shift();
          if (next === "pending") {
            events.push("set pending");
            throw new OutcomeUnknown(1n, options.settle as Promise<SentResult | null>);
          }
          events.push(`set ${next}`);
          return nextResult({ orderSeq: next });
        },
        cancelTrigger: async (_marketId, kind) => {
          const data = Buffer.from(setup.calls.cancelTrigger(keyCall(), kind).data);
          const handle = data.readBigUInt64LE(data.length - 8);
          events.push(`remove ${handle}`);
          return options.removal?.(handle) ?? nextResult();
        },
        syncView: async () => nextResult(),
      },
    });
    return { ...setup, events };
  }

  it("sets the new exit first, then removes the one it replaces by its own handle", async () => {
    const { rollup, calls, events, storage } = editing({ handles: [21n, 22n] });
    await rollup.setTrigger(NEXT_WALLET, "NSOL-PERP", { ...REQUEST, replaces: false });
    const result = await rollup.setTrigger(NEXT_WALLET, "NSOL-PERP", REQUEST);
    expect(result).toEqual({ kind: "ok" });
    expect(events).toEqual(["set 21", "set 22", "remove 21"]);
    expect(calls.exitHandles(0, "stopLoss")).toEqual([22n]);
    expect(keptHandles(storage).map((kept) => kept.handle)).toEqual([22n]);
  });

  it("keeps the exit it replaces when the new one is refused", async () => {
    const { rollup, calls } = nextSetup({
      view: () => nextView(1_000n),
      client: {
        setTrigger: async () =>
          nextResult({ status: RESULT_STATUS_CODE.refused, code: NEXT_PROGRAM_ERROR.exitLimit }),
        cancelTrigger: async () => {
          throw new Error("must not be sent");
        },
      },
    });
    calls.rememberExit(0, "stopLoss", 21n);
    const result = await rollup.setTrigger(NEXT_WALLET, "NSOL-PERP", REQUEST);
    expect(result.kind).toBe("refused");
    expect(calls.exitHandles(0, "stopLoss")).toEqual([21n]);
  });

  it("says plainly that the earlier exit may still be active when it could not be removed", async () => {
    const { rollup, calls } = editing({
      handles: [21n, 22n],
      removal: () =>
        nextResult({ status: RESULT_STATUS_CODE.refused, code: NEXT_PROGRAM_ERROR.exitInvalid }),
    });
    await rollup.setTrigger(NEXT_WALLET, "NSOL-PERP", { ...REQUEST, replaces: false });
    const result = await rollup.setTrigger(NEXT_WALLET, "NSOL-PERP", REQUEST);
    expect(result.kind).toBe("ok");
    expect(result.kind === "ok" && result.warning).toMatch(/earlier stop loss .*may still/i);
    expect(result.kind === "ok" && result.warning).toContain(
      "Open Edit TP/SL, remove the stop loss and save, then set it again.",
    );
    expect(calls.exitHandles(0, "stopLoss")).toEqual([21n, 22n]);
  });

  it("says plainly that an earlier exit set from another device was not removed", async () => {
    const { rollup, events } = editing({ handles: [22n] });
    const result = await rollup.setTrigger(NEXT_WALLET, "NSOL-PERP", REQUEST);
    expect(events).toEqual(["set 22"]);
    expect(result.kind === "ok" && result.warning).toMatch(/earlier stop loss .*may still/i);
    expect(result.kind === "ok" && result.warning).toContain(
      "To remove it, use the device that set it.",
    );
  });

  it("removes the replaced exit once a set that was slow to confirm lands", async () => {
    let land: (result: OrderResult | null) => void = () => {};
    const settle = new Promise<OrderResult | null>((resolve) => {
      land = resolve;
    });
    const { rollup, calls, events } = editing({ handles: [21n, "pending"], settle });
    await rollup.setTrigger(NEXT_WALLET, "NSOL-PERP", { ...REQUEST, replaces: false });
    const result = await rollup.setTrigger(NEXT_WALLET, "NSOL-PERP", REQUEST);
    expect(result.kind).toBe("pending");
    land(nextResult({ orderSeq: 22n }));
    const settled = result.kind === "pending" ? await result.pending.settled : result;
    expect(settled).toEqual({ kind: "ok" });
    expect(events).toEqual(["set 21", "set pending", "remove 21"]);
    expect(calls.exitHandles(0, "stopLoss")).toEqual([22n]);
  });

  it("removes only the position's own exit, never one an order carried", async () => {
    const { rollup, calls, events } = editing({ handles: [21n] });
    calls.rememberExit(0, "stopLoss", 11n, "order");
    await rollup.setTrigger(NEXT_WALLET, "NSOL-PERP", { ...REQUEST, replaces: false });
    expect(await rollup.cancelTrigger(NEXT_WALLET, "NSOL-PERP", "stopLoss")).toEqual({
      kind: "ok",
    });
    expect(events).toEqual(["set 21", "remove 21"]);
    expect(calls.exitHandles(0, "stopLoss")).toEqual([11n]);
  });
});

describe("a session built on one layout while the exchange runs another", () => {
  it("sends nothing and says the exchange has changed", async () => {
    const sent: string[] = [];
    const { rollup } = nextSetup({
      word: LAYOUT_WORD.current,
      client: {
        cancelAll: async () => {
          sent.push("cancelAll");
          return nextResult();
        },
      },
    });
    const result = await rollup.cancelAllInMarket(NEXT_WALLET, "NSOL-PERP");
    expect(sent).toEqual([]);
    expect(JSON.stringify(result)).toContain(LAYOUT_CHANGED_REASON);
  });
});

describe("an order on a spot market on the next layout", () => {
  it("names only the page that holds the market's own row, as the exchange asks", () => {
    const perps = [0, 1, 2, 3, 4, 5, 6, 7, 8];
    const calls = new NextLayoutCalls(PACKAGE_PROGRAM_ID, {
      ...NEXT_PAGES,
      riskPages: [0, 1],
      perps,
    });
    const order = nextOrderInput();
    const spot = { ...keyCall(), marketId: 9 };
    const expected = new InstructionsV4(PACKAGE_PROGRAM_ID).placeOrder(
      { ...spot, riskPages: [1], withExt: false },
      order,
    );
    expect(calls.placeOrder(spot, order).keys).toEqual(expected.keys);
    const perp = { ...keyCall(), marketId: 8 };
    const perpExpected = new InstructionsV4(PACKAGE_PROGRAM_ID).placeOrder(
      { ...perp, riskPages: [0, 1], withExt: false },
      order,
    );
    expect(calls.placeOrder(perp, order).keys).toEqual(perpExpected.keys);
  });
});

describe("a move between collateral and spot that the exchange refuses", () => {
  const onSpot = (transfer: TraderClientLike["transferBetweenBalances"]) => {
    const setup = nextSetup({ client: { transferBetweenBalances: transfer } });
    const [market] = setup.session.deployment.markets;
    setup.session.deployment.markets = [{ ...market, kind: "spot" }];
    return setup;
  };
  const waiting = describeTransferRefusal(NEXT_PROGRAM_ERROR.profitWaiting, true);

  it("says while profit waits that nothing moves to spot, however the refusal comes back", async () => {
    const thrown = onSpot(async () => {
      throw programRefusal(NEXT_PROGRAM_ERROR.profitWaiting);
    });
    const written = onSpot(async () =>
      nextResult({ status: RESULT_STATUS_CODE.refused, code: NEXT_PROGRAM_ERROR.profitWaiting }),
    );
    for (const { rollup } of [thrown, written]) {
      expect(await rollup.transferBetweenBalances(NEXT_WALLET, true, "1")).toEqual({
        kind: "error",
        message: waiting,
      });
    }
  });
});
