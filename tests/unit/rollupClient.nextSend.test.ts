import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { LAYOUT_CHANGED_REASON } from "@/lib/rollup/layout";
import { loadExitHandles } from "@/lib/rollup/exitHandleStore";
import { NEXT_PROGRAM_ERROR } from "@/lib/rollup/nextRefusals";
import { TRIGGERS_NOT_LIVE_REASON } from "@/lib/rollup/triggerOutcome";
import { LAYOUT_WORD, NEXT_GATE, NEXT_RESULT_KIND } from "@/lib/rollup/sdkNext";
import {
  RESULT_STATUS_CODE,
  TRIGGER_KIND_CODE,
  type OrderKeyCall,
  type OrderResult,
  type Placed,
} from "@/lib/rollup/sdk";
import type { TraderClientLike } from "@/lib/rollup/session";
import type { NewOrderInput } from "@/lib/trading/types";
import {
  ALL_GATES,
  NEXT_WALLET,
  nextResult,
  nextSetup,
  nextView,
} from "./support/nextLayoutFixtures";

const PLACE_KIND = 1;
const FILLED = 1;
const ORDER_ID = 77n;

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

const keyCall = (): OrderKeyCall => {
  const key = Keypair.generate().publicKey;
  return {
    orderKey: key,
    owner: key,
    expiresAt: 0n,
    replacement: key,
    clientOrderId: ORDER_ID,
    marketId: 0,
  };
};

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
    const bare = calls.placeOrder(keyCall(), {
      side: 0,
      orderType: 0,
      price: 1n,
      size: 1n,
      reduceOnly: false,
      secret: new Uint8Array(16),
      expiry: 0n,
    }).data.length;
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
    expect(loadExitHandles(storage, NEXT_WALLET.address)).toEqual([
      { marketId: 0, kind: "takeProfit", handle: 11n },
    ]);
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
    expect(loadExitHandles(storage, NEXT_WALLET.address)).toHaveLength(1);
    expect(await rollup.cancelTrigger(NEXT_WALLET, "NSOL-PERP", "takeProfit")).toEqual({
      kind: "ok",
    });
    expect(cancelled).toEqual([TRIGGER_KIND_CODE.takeProfit]);
    expect(calls.exitHandles(0, "takeProfit")).toEqual([]);
    expect(loadExitHandles(storage, NEXT_WALLET.address)).toEqual([]);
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
    expect(loadExitHandles(storage, NEXT_WALLET.address)).toEqual([]);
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
