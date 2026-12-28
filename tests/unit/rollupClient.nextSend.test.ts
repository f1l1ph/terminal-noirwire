import { Keypair, type TransactionInstruction } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import { LAYOUT_CHANGED_REASON } from "@/lib/rollup/layout";
import { NEXT_PROGRAM_ERROR } from "@/lib/rollup/nextRefusals";
import { describeProgramError, describeTransferRefusal } from "@/lib/rollup/refusals";
import { TRIGGERS_NOT_LIVE_REASON } from "@/lib/rollup/triggerOutcome";
import {
  LAYOUT_WORD,
  NEXT_GATE,
  NEXT_RESULT_KIND,
  NextLayoutCalls,
  type ListedExitFacts,
} from "@/lib/rollup/sdkNext";
import { InstructionsV4 } from "@noirwire/orderbook";
import {
  OutcomeUnknown,
  PACKAGE_PROGRAM_ID,
  RESULT_STATUS_CODE,
  type OrderResult,
  type Placed,
  type View,
} from "@/lib/rollup/sdk";
import type { TraderClientLike } from "@/lib/rollup/session";
import { FILL_LIMIT_REASON } from "@/lib/trading/fillLimit";
import { earlierExitKept } from "@/lib/trading/rollupClient";
import type { NewOrderInput } from "@/lib/trading/types";
import {
  ALL_GATES,
  NEXT_PAGES,
  NEXT_WALLET,
  nextKeyCall,
  nextMarket,
  nextOrderInput,
  nextResult,
  nextSetup,
  nextView,
  type SentResult,
} from "./support/nextLayoutFixtures";
import { programRefusal } from "./support/rollupFixtures";

const PLACE_KIND = 1;
const FILLED = 1;
const ORDER_ID = 77n;
const LISTED_KIND = 13;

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

type SentOrder = Parameters<TraderClientLike["placeOrder"]>[1];

/** What the exchange answers an order with: filled, with `written` before its own result, newest first. */
function placedAnswer(
  order: SentOrder,
  written: OrderResult[] = [],
  place: Partial<OrderResult> = {},
): Placed {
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
    secret: order.secret ?? new Uint8Array(16),
    view: nextView(1_000n, 4, [...written, result]),
    sentAt: 0,
    resultAt: 1,
  } as unknown as Placed;
}

/** A placing client that records how long the order's instruction was, and answers with `written`, newest first. */
function placing(written: OrderResult[], place: Partial<OrderResult> = {}) {
  const sizes: number[] = [];
  const setup = nextSetup({
    client: {
      placeOrder: (async (_marketId, order) => {
        const sent = { ...order, secret: order.secret ?? new Uint8Array(16), expiry: 0n };
        sizes.push(setup.calls.placeOrder(keyCall(), sent).data.length);
        return placedAnswer(order, written, place);
      }) as TraderClientLike["placeOrder"],
    },
  });
  return { ...setup, sizes };
}

const listedExit = (over: Partial<ListedExitFacts> = {}): ListedExitFacts => ({
  handle: 21n,
  kind: "stopLoss",
  trigger: 140_000n,
  worst: 138_600n,
  lots: null,
  fromOrder: false,
  state: "armed",
  unfillable: false,
  blocked: false,
  ...over,
});

const OWN_STOP = listedExit();
const CARRIED_STOP = listedExit({ handle: 11n, lots: 400n, fromOrder: true });
const OWN_PROFIT = listedExit({ handle: 31n, kind: "takeProfit", trigger: 160_000n });

/**
 * A client on a position of one lot whose lists answer with `lists` in turn
 * (the last one again after), recording every exit call it is sent.
 */
function exitsSetup(options: {
  lists: (ListedExitFacts[] | Error)[];
  replace?: (handle: bigint) => SentResult;
  remove?: (handle: bigint) => SentResult;
  client?: Partial<TraderClientLike>;
  gates?: number;
}) {
  const events: string[] = [];
  const lists = [...options.lists];
  const setup = nextSetup({
    view: () => nextView(1_000n),
    gates: options.gates,
    client: {
      listExits: async () => {
        events.push("list");
        const next = lists.length > 1 ? lists.shift() : lists[0];
        if (next instanceof Error) throw next;
        return { ...nextResult({ kind: LISTED_KIND }), exits: next ?? [] };
      },
      replaceExit: async (_marketId, handle, spec) => {
        events.push(`replace ${handle} at ${spec.trigger}`);
        return options.replace?.(handle) ?? nextResult({ orderSeq: 51n });
      },
      setTrigger: async (_marketId, trigger) => {
        events.push(`set at ${trigger.triggerPrice}`);
        return nextResult({ orderSeq: 41n });
      },
      cancelTrigger: async (_marketId, kind) => {
        const data = Buffer.from(setup.calls.cancelTrigger(keyCall(), kind).data);
        const handle = data.readBigUInt64LE(data.length - 8);
        events.push(`remove ${handle}`);
        return options.remove?.(handle) ?? nextResult();
      },
      cancelExits: async () => {
        events.push("remove all");
        return nextResult({ cancelled: 2n });
      },
      syncView: async () => {
        events.push("sync");
        return nextResult();
      },
      ...options.client,
    },
  });
  return { ...setup, events };
}

const refusedWith = (code: number) => nextResult({ status: RESULT_STATUS_CODE.refused, code });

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

  it("reports each exit as the exchange wrote it", async () => {
    const { rollup } = placing([
      exitResult({ status: RESULT_STATUS_CODE.refused, code: NEXT_PROGRAM_ERROR.exitInvalid }),
      exitResult({ orderSeq: 11n }),
    ]);
    const result = await rollup.placeOrder(NEXT_WALLET, ORDER);
    expect(result.status).toBe("filled");
    expect(result.exits?.travelled).toEqual(["tp", "sl"]);
    expect(Object.keys(result.exits?.refusals ?? {})).toEqual(["sl"]);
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
    const { rollup } = placing([], {
      status: RESULT_STATUS_CODE.refused,
      code: NEXT_PROGRAM_ERROR.exitOnClosingOrder,
      filled: 0n,
    });
    const result = await rollup.placeOrder(NEXT_WALLET, ORDER);
    expect(result.status).toBe("rejected");
    expect(result.exits).toBeUndefined();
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

/** A view of a resting bid of `bidLots` lots, with its order listed or, after a list of exits, not. */
function restingView(bidLots: bigint, orderListed: boolean, resultsWritten: number): View {
  const view = nextView(1_000n, resultsWritten);
  const slot = view.snapshot.seat.positions[0];
  return {
    ...view,
    snapshot: {
      ...view.snapshot,
      seat: {
        ...view.snapshot.seat,
        positions: [{ ...slot, openBidLots: bidLots }],
      },
      orders: orderListed
        ? [{ sequence: 9n, side: 0, price: 150_000n, remaining: bidLots, expiry: 0n }]
        : [],
    },
  } as unknown as View;
}

describe("a position's exits as the exchange lists them on the next layout", () => {
  it("shows each exit the exchange lists, read when the market is refreshed", async () => {
    const carried = listedExit({
      handle: 11n,
      kind: "takeProfit",
      trigger: 160_000n,
      worst: 0n,
      lots: 400n,
      fromOrder: true,
      state: "waiting",
    });
    const { rollup } = exitsSetup({ lists: [[OWN_STOP, carried]] });
    expect(await rollup.syncMarket(NEXT_WALLET, "NSOL-PERP")).toBe(true);
    const state = await rollup.fetchState(NEXT_WALLET);
    expect(state.exits?.["NSOL-PERP"]?.exits).toEqual([
      {
        id: "21",
        kind: "stopLoss",
        price: "140.00",
        size: null,
        slippageBps: 100,
        withOrder: false,
        state: "armed",
      },
      {
        id: "11",
        kind: "takeProfit",
        price: "160.00",
        size: "0.400",
        slippageBps: null,
        withOrder: true,
        state: "waiting",
      },
    ]);
    expect(state.exits?.["NSOL-PERP"]?.stale).toBeUndefined();
    expect(state.exitsHeld).toEqual({ "NSOL-PERP": 2 });
  });

  it("reads a stuck exit as stuck, as the exchange marks it", async () => {
    const { rollup } = exitsSetup({
      lists: [[listedExit({ unfillable: true }), listedExit({ handle: 22n, blocked: true })]],
    });
    await rollup.syncMarket(NEXT_WALLET, "NSOL-PERP");
    const state = await rollup.fetchState(NEXT_WALLET);
    expect(state.exits?.["NSOL-PERP"]?.exits.map((exit) => exit.state)).toEqual([
      "unfillable",
      "blockedByRestingOrders",
    ]);
  });

  it("shows none that the latest list no longer holds", async () => {
    const { rollup } = exitsSetup({ lists: [[OWN_STOP], []] });
    await rollup.syncMarket(NEXT_WALLET, "NSOL-PERP");
    await rollup.syncMarket(NEXT_WALLET, "NSOL-PERP");
    const state = await rollup.fetchState(NEXT_WALLET);
    expect(state.exits?.["NSOL-PERP"]?.exits).toEqual([]);
    expect(state.exitsHeld).toEqual({});
  });

  it("marks the list as last read when listing again fails, never as live", async () => {
    const { rollup } = exitsSetup({
      lists: [[OWN_STOP], new Error("the view no longer holds the exits listed on market 0")],
    });
    expect(await rollup.syncMarket(NEXT_WALLET, "NSOL-PERP")).toBe(true);
    expect(await rollup.syncMarket(NEXT_WALLET, "NSOL-PERP")).toBe(false);
    const listed = (await rollup.fetchState(NEXT_WALLET)).exits?.["NSOL-PERP"];
    expect(listed?.stale).toBe(true);
    expect(listed?.exits.map((exit) => exit.id)).toEqual(["21"]);
  });

  it("lists the exits after the market's sync, so the view still shows its orders", async () => {
    const { rollup, events } = exitsSetup({ lists: [[]] });
    await rollup.syncMarket(NEXT_WALLET, "NSOL-PERP");
    expect(events).toEqual(["list", "sync"]);
  });

  it("lists the exits again after an order and after a cancel", async () => {
    const { rollup, events } = exitsSetup({
      lists: [[]],
      client: {
        placeOrder: (async (_marketId, order) =>
          placedAnswer(order)) as TraderClientLike["placeOrder"],
        cancelAll: async () => nextResult({ cancelled: 1n }),
      },
    });
    await rollup.placeOrder(NEXT_WALLET, { ...ORDER, exits: undefined });
    await vi.waitFor(() => expect(events).toEqual(["list"]));
    await rollup.cancelAllInMarket(NEXT_WALLET, "NSOL-PERP");
    await vi.waitFor(() => expect(events).toEqual(["list", "list"]));
  });

  it("lists nothing while the exchange has exits switched off", async () => {
    const { rollup, events } = exitsSetup({
      lists: [[OWN_STOP]],
      gates: ALL_GATES & ~NEXT_GATE.attachedExits,
    });
    await rollup.syncMarket(NEXT_WALLET, "NSOL-PERP");
    expect(events).toEqual(["sync"]);
    expect((await rollup.fetchState(NEXT_WALLET)).exits).toBeUndefined();
  });

  it("keeps the resting orders shown when a list takes the place of the view's order list", async () => {
    const views = [restingView(1_000n, true, 2), restingView(1_000n, false, 3)];
    const { rollup } = nextSetup({ view: () => views.shift() ?? restingView(1_000n, false, 3) });
    expect((await rollup.fetchState(NEXT_WALLET)).openOrders).toHaveLength(1);
    expect((await rollup.fetchState(NEXT_WALLET)).openOrders).toHaveLength(1);
  });
});

describe("an exit edited or removed on the next layout", () => {
  const STOP = {
    kind: "stopLoss" as const,
    price: "145.00",
    worstPrice: "143.55",
    size: null,
  };

  it("edits the position's own exit in place, by the id the exchange listed", async () => {
    const { rollup, events } = exitsSetup({ lists: [[OWN_STOP, OWN_PROFIT]] });
    expect(await rollup.setTrigger(NEXT_WALLET, "NSOL-PERP", STOP)).toEqual({ kind: "ok" });
    expect(events.slice(0, 2)).toEqual(["list", "replace 21 at 145000"]);
    expect(events.filter((event) => event.startsWith("set") || event.startsWith("remove"))).toEqual(
      [],
    );
  });

  it("sets a new exit when the position holds none of that kind", async () => {
    const { rollup, events } = exitsSetup({ lists: [[OWN_PROFIT]] });
    expect(await rollup.setTrigger(NEXT_WALLET, "NSOL-PERP", STOP)).toEqual({ kind: "ok" });
    expect(events.slice(0, 2)).toEqual(["list", "set at 145000"]);
  });

  it("sets a new exit when the one it edits is already gone", async () => {
    const { rollup, events } = exitsSetup({
      lists: [[OWN_STOP]],
      replace: () => refusedWith(NEXT_PROGRAM_ERROR.exitNotFound),
    });
    expect(await rollup.setTrigger(NEXT_WALLET, "NSOL-PERP", STOP)).toEqual({ kind: "ok" });
    expect(events.slice(0, 3)).toEqual(["list", "replace 21 at 145000", "set at 145000"]);
  });

  it("changes nothing when the edit is refused, and says why in plain words", async () => {
    const { rollup, events } = exitsSetup({
      lists: [[OWN_STOP]],
      replace: () => refusedWith(NEXT_PROGRAM_ERROR.exitInvalid),
    });
    const result = await rollup.setTrigger(NEXT_WALLET, "NSOL-PERP", STOP);
    expect(result.kind).toBe("refused");
    expect(result.kind === "refused" && result.reason).toBe(
      describeProgramError(NEXT_PROGRAM_ERROR.exitInvalid),
    );
    expect(events).toEqual(["list", "replace 21 at 145000"]);
  });

  it("takes back the other exits of that kind once the edit holds, and no other kind", async () => {
    const { rollup, events } = exitsSetup({ lists: [[OWN_STOP, CARRIED_STOP, OWN_PROFIT]] });
    expect(await rollup.setTrigger(NEXT_WALLET, "NSOL-PERP", STOP)).toEqual({ kind: "ok" });
    expect(events.filter((event) => event.startsWith("re"))).toEqual([
      "replace 21 at 145000",
      "remove 11",
    ]);
  });

  it("says plainly that an earlier exit may still close the position when it stays", async () => {
    const { rollup } = exitsSetup({
      lists: [[OWN_STOP, CARRIED_STOP]],
      remove: () => refusedWith(NEXT_PROGRAM_ERROR.exitInvalid),
    });
    expect(await rollup.setTrigger(NEXT_WALLET, "NSOL-PERP", STOP)).toEqual({
      kind: "ok",
      warning: earlierExitKept("stopLoss"),
    });
  });

  it("sends nothing when the exits cannot be read first", async () => {
    const { rollup, events } = exitsSetup({ lists: [new Error("no answer")] });
    const result = await rollup.setTrigger(NEXT_WALLET, "NSOL-PERP", STOP);
    expect(result.kind).toBe("refused");
    expect(result.kind === "refused" && result.reason).toMatch(
      /could not be read .*Nothing was changed/,
    );
    expect(events).toEqual(["list"]);
  });

  it("removes every exit of a kind by its id, and leaves the other kind", async () => {
    const { rollup, events } = exitsSetup({ lists: [[OWN_STOP, CARRIED_STOP, OWN_PROFIT]] });
    expect(await rollup.cancelTrigger(NEXT_WALLET, "NSOL-PERP", "stopLoss")).toEqual({
      kind: "ok",
    });
    expect(events.filter((event) => event.startsWith("remove"))).toEqual([
      "remove 21",
      "remove 11",
    ]);
  });

  it("takes back every exit in one call when all that are left are of that kind", async () => {
    const { rollup, events } = exitsSetup({ lists: [[OWN_STOP, CARRIED_STOP]] });
    expect(await rollup.cancelTrigger(NEXT_WALLET, "NSOL-PERP", "stopLoss")).toEqual({
      kind: "ok",
    });
    expect(events.filter((event) => event.startsWith("remove"))).toEqual(["remove all"]);
  });

  it("counts an exit already gone as removed", async () => {
    const { rollup } = exitsSetup({
      lists: [[OWN_STOP, OWN_PROFIT]],
      remove: () => refusedWith(NEXT_PROGRAM_ERROR.exitNotFound),
    });
    expect(await rollup.cancelTrigger(NEXT_WALLET, "NSOL-PERP", "stopLoss")).toEqual({
      kind: "ok",
    });
  });

  it("removes nothing when the list holds none of that kind", async () => {
    const { rollup, events } = exitsSetup({ lists: [[OWN_PROFIT]] });
    expect(await rollup.cancelTrigger(NEXT_WALLET, "NSOL-PERP", "stopLoss")).toEqual({
      kind: "ok",
    });
    expect(events.filter((event) => event.startsWith("remove"))).toEqual([]);
  });

  it("stops at an exit that stays, and says why", async () => {
    const { rollup } = exitsSetup({
      lists: [[OWN_STOP, OWN_PROFIT]],
      remove: () => refusedWith(NEXT_PROGRAM_ERROR.exitInvalid),
    });
    const result = await rollup.cancelTrigger(NEXT_WALLET, "NSOL-PERP", "stopLoss");
    expect(result.kind === "refused" && result.reason).toBe(
      describeProgramError(NEXT_PROGRAM_ERROR.exitInvalid),
    );
  });
});

describe("an exit edit that was slow to confirm", () => {
  it("takes back the others of its kind once it lands", async () => {
    let land: (result: OrderResult | null) => void = () => {};
    const settle = new Promise<OrderResult | null>((resolve) => {
      land = resolve;
    });
    const { rollup, events } = exitsSetup({
      lists: [[OWN_STOP, CARRIED_STOP]],
      client: {
        replaceExit: async (_marketId, handle) => {
          events.push(`replace ${handle}`);
          throw new OutcomeUnknown(1n, settle as Promise<SentResult | null>);
        },
      },
    });
    const result = await rollup.setTrigger(NEXT_WALLET, "NSOL-PERP", {
      kind: "stopLoss",
      price: "145.00",
      worstPrice: "143.55",
      size: null,
    });
    expect(result.kind).toBe("pending");
    land(nextResult({ orderSeq: 51n }));
    const settled = result.kind === "pending" ? await result.pending.settled : result;
    expect(settled).toEqual({ kind: "ok" });
    expect(events.filter((event) => event.startsWith("re"))).toEqual(["replace 21", "remove 11"]);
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

describe("a withdrawal by order key on the next layout", () => {
  const key = Keypair.generate().publicKey;
  const token = { mint: key, custodyNonce: 0n };
  const withdrawalOf = (calls: NextLayoutCalls) =>
    calls.withdrawByKey(key, key, key, 0n, key, token, { collateral: true }, 1n);
  const expected = (woundDown: number[]) =>
    new InstructionsV4(PACKAGE_PROGRAM_ID).withdrawByKey(
      key,
      key,
      key,
      0n,
      key,
      token,
      { collateral: true },
      1n,
      NEXT_PAGES.riskPages,
      NEXT_PAGES.poolPages,
      NEXT_PAGES.principal,
      woundDown,
    );

  /** Withdraws by key over a seat holding `base` lots of market 0, whose settlement price is `windDownPrice`; gives the instruction the client built. */
  async function withdrawn(options: { base: bigint; windDownPrice: bigint; gates?: number }) {
    let sent: TransactionInstruction | null = null;
    const setup = nextSetup({
      view: () => nextView(options.base),
      gates: options.gates,
      next: {
        readMarkets: async () =>
          new Map([[0, nextMarket({ windDownPrice: options.windDownPrice })]]),
      },
      client: {
        withdrawByKey: async () => {
          sent = withdrawalOf(setup.calls);
          return {} as never;
        },
      },
    });
    expect(await setup.rollup.withdrawByKey(NEXT_WALLET, 1n)).toEqual({ kind: "withdrawn" });
    if (!sent) throw new Error("nothing was built");
    return sent as TransactionInstruction;
  }

  it("names the market being closed that the seat holds, so it is valued at its settlement price", async () => {
    const sent = await withdrawn({ base: 3n, windDownPrice: 14_000n });
    expect(sent.keys).toEqual(expected([0]).keys);
  });

  it("names no market the seat holds nothing on, and none that is not being closed", async () => {
    expect((await withdrawn({ base: 0n, windDownPrice: 14_000n })).keys).toEqual(expected([]).keys);
    expect((await withdrawn({ base: 3n, windDownPrice: 0n })).keys).toEqual(expected([]).keys);
  });

  it("names none while the exchange states no sessions, which would refuse it", async () => {
    const sent = await withdrawn({
      base: 3n,
      windDownPrice: 14_000n,
      gates: ALL_GATES & ~NEXT_GATE.sessions,
    });
    expect(sent.keys).toEqual(expected([]).keys);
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
