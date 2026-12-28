import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AccountDock } from "@/components/AccountDock";
import type { PublicFill } from "@/lib/market-data/types";
import { deriveRollupOwnFills, ownFillSecrets } from "@/lib/rollup/ownFills";
import { fillReceipt, RESULT_STATUS_CODE, type OrderResult, type Placed } from "@/lib/rollup/sdk";
import { NEXT_PROGRAM_ERROR } from "@/lib/rollup/nextRefusals";
import { loadTrackedSecrets } from "@/lib/rollup/secretStore";
import { NEXT_RESULT_KIND, type ListedExitFacts, type NextExit } from "@/lib/rollup/sdkNext";
import type { TraderClientLike } from "@/lib/rollup/session";
import type { OwnFillRecord } from "@/lib/trading/tags";
import type { NewOrderInput, TriggerKind, WalletIdentity } from "@/lib/trading/types";
import { bytesToHex } from "@/lib/wallet/index";
import { NEXT_WALLET, nextResult, nextSetup, nextView } from "./support/nextLayoutFixtures";
import { PERP_MARKET } from "./support/rollupFixtures";

const ORDER_ID = 77n;
const PLACE_KIND = 1;
const FILLED = 1;
const LISTED_KIND = 13;
const TP_HANDLE = 11n;
const SL_HANDLE = 12n;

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

/** What the exchange wrote for one exit the order carried. */
const exitWritten = (over: Partial<OrderResult>) =>
  nextResult({ clientOrderId: ORDER_ID, kind: NEXT_RESULT_KIND.setTrigger, ...over });

/** Both exits set, newest first: the take profit was carried first. */
const BOTH_SET = [exitWritten({ orderSeq: SL_HANDLE }), exitWritten({ orderSeq: TP_HANDLE })];

const listedExit = (handle: bigint, kind: TriggerKind): ListedExitFacts => ({
  handle,
  kind,
  trigger: kind === "takeProfit" ? 160_000n : 140_000n,
  worst: 0n,
  lots: null,
  fromOrder: true,
  orderShareBps: null,
  state: "armed",
  unfillable: false,
  blocked: false,
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function receiptTag(bytes: Uint8Array): string {
  let value = 0n;
  for (const byte of bytes.slice(0, 8)) value = (value << 8n) | BigInt(byte);
  return value.toString();
}

const STRANGER = new Uint8Array(16).fill(99);

/** A sell on the public tape that the order of `secret` took, against someone else's resting order. */
function tapeFill(
  secret: Uint8Array,
  sequence: number,
  over: Partial<PublicFill> = {},
): PublicFill {
  return {
    market: "NSOL-PERP",
    price: "160.000000",
    size: "1.000000",
    takerSide: "sell",
    takerTag: receiptTag(fillReceipt(secret, BigInt(sequence), "taker")),
    makerTag: receiptTag(fillReceipt(STRANGER, BigInt(sequence), "maker")),
    timestampMs: 1_000,
    sequence,
    ...over,
  };
}

/**
 * A trading client on the next layout over a position of one lot. An order is
 * answered with its exits written as `written` (newest first); the exits list
 * answers with `lists.current`.
 */
function exchange(written: OrderResult[] = BOTH_SET, place?: () => Promise<Placed>) {
  const lists = {
    current: [listedExit(TP_HANDLE, "takeProfit"), listedExit(SL_HANDLE, "stopLoss")],
  };
  const positionSecrets: Uint8Array[] = [];
  const orderSecrets: Uint8Array[] = [];
  const setup = nextSetup({
    view: () => nextView(1_000n),
    client: {
      placeOrder: (async (_marketId, order) => {
        orderSecrets.push(order.secret ?? new Uint8Array(16));
        if (place) return place();
        const result = nextResult({
          clientOrderId: ORDER_ID,
          kind: PLACE_KIND,
          status: FILLED,
          filled: 1_000n,
        });
        return {
          outcome: "placed",
          clientOrderId: ORDER_ID,
          result,
          secret: order.secret,
          view: nextView(1_000n, 4, [...written, result]),
          sentAt: 0,
          resultAt: 1,
        } as unknown as Placed;
      }) as TraderClientLike["placeOrder"],
      listExits: async () => ({ ...nextResult({ kind: LISTED_KIND }), exits: lists.current }),
      setTrigger: async (_marketId, trigger) => {
        positionSecrets.push(trigger.secret ?? new Uint8Array(16));
        return nextResult({ orderSeq: 41n });
      },
      syncView: async () => nextResult(),
    },
  });
  const carried = vi.spyOn(setup.calls, "carryExits");
  const wallet: WalletIdentity = {
    ...NEXT_WALLET,
    address: setup.session.owner.publicKey.toBase58(),
  };
  const exitSecret = (kind: TriggerKind) => {
    const exits = carried.mock.calls[0][1] as readonly NextExit[];
    return exits.find((exit) => exit.kind === kind)!.secret;
  };
  const tracked = () => loadTrackedSecrets(setup.storage, wallet.address);
  /** This device's own fills on `tape`, recognised from what it keeps, as the Fills tab reads them. */
  const ownFills = (tape: PublicFill[]) => {
    const own = ownFillSecrets(tracked());
    return deriveRollupOwnFills(tape, own.secrets, own.exitKinds);
  };
  return { ...setup, wallet, lists, exitSecret, orderSecrets, positionSecrets, tracked, ownFills };
}

function fillsTab(fills: OwnFillRecord[]): string {
  return renderToStaticMarkup(
    <AccountDock
      tab="fills"
      onTabChange={() => {}}
      positions={[]}
      openOrders={[]}
      ownFills={fills}
      balances={[]}
      collateral={null}
      marketSettings={(id) => (id === PERP_MARKET.id ? PERP_MARKET : undefined)}
      marksByMarket={{}}
      now={1_000}
      hasWallet
      quoteSymbol="nUSD"
      onTransfer={null}
      onClosePosition={() => {}}
      onReducePosition={() => {}}
      onCancelOrder={() => {}}
      cancellingOrderIds={new Set()}
    />,
  );
}

describe("the fill of a take profit or stop loss the exchange fired", () => {
  it("shows a take profit sent with an order in Fills as a take profit, at its size and price", async () => {
    const ex = exchange();
    await ex.rollup.placeOrder(ex.wallet, ORDER);
    const opening = tapeFill(ex.orderSecrets[0], 500, {
      takerSide: "buy",
      price: "150.000000",
    });
    const fired = tapeFill(ex.exitSecret("takeProfit"), 501);

    const fills = ex.ownFills([fired, opening]);
    expect(fills).toHaveLength(2);
    expect(fills[0]).toMatchObject({
      sequence: 501,
      exit: "takeProfit",
      side: "sell",
      role: "taker",
      price: "160.000000",
      size: "1.000000",
    });
    expect(fills[1].exit).toBeUndefined();

    const html = fillsTab(fills);
    expect(html).toContain("Take profit");
    expect(html).toContain("160.00");
    expect(html).toContain("1.000");
    expect(html.match(/Take profit/g)).toHaveLength(1);
  });

  it("shows a stop loss sent with an order as a stop loss, at the part it closed", async () => {
    const ex = exchange();
    await ex.rollup.placeOrder(ex.wallet, ORDER);
    const fired = tapeFill(ex.exitSecret("stopLoss"), 502, {
      price: "140.000000",
      size: "0.400000",
    });
    const [fill] = ex.ownFills([fired]);
    expect(fill).toMatchObject({ exit: "stopLoss", side: "sell", price: "140.000000" });
    expect(fill.size).toBe("0.400000");
    expect(fillsTab([fill])).toContain("Stop loss");
  });

  it("shows a stop loss set on the position as a stop loss", async () => {
    const ex = exchange();
    ex.lists.current = [];
    const result = await ex.rollup.setTrigger(ex.wallet, "NSOL-PERP", {
      kind: "stopLoss",
      price: "140.00",
      worstPrice: "138.60",
      size: null,
    });
    expect(result.kind).toBe("ok");
    const fired = tapeFill(ex.positionSecrets[0], 600, { price: "139.990000" });
    const [fill] = ex.ownFills([fired]);
    expect(fill).toMatchObject({
      exit: "stopLoss",
      side: "sell",
      price: "139.990000",
      size: "1.000000",
    });
  });

  it("leaves out another trader's fired exit", async () => {
    const ex = exchange();
    await ex.rollup.placeOrder(ex.wallet, ORDER);
    const theirs = tapeFill(new Uint8Array(16).fill(42), 700);
    expect(ex.ownFills([theirs])).toEqual([]);
  });

  it("shows a fill the tape holds twice once", async () => {
    const ex = exchange();
    await ex.rollup.placeOrder(ex.wallet, ORDER);
    const fired = tapeFill(ex.exitSecret("takeProfit"), 800);
    const fills = ex.ownFills([fired, { ...fired }]);
    expect(fills).toHaveLength(1);
    expect(fills[0].exit).toBe("takeProfit");
    expect(fillsTab(fills).match(/Take profit/g)).toHaveLength(1);
  });
});

describe("the secrets of the exits an order carries", () => {
  it("keeps each exit the exchange holds past the cap, and keeps one that has gone as the newest", async () => {
    const ex = exchange();
    await ex.rollup.placeOrder(ex.wallet, ORDER);
    await settle();
    const pinned = () => ex.tracked().filter((entry) => entry.pinned);
    expect(pinned().map((entry) => entry.trigger)).toEqual(["takeProfit", "stopLoss"]);

    ex.lists.current = [listedExit(SL_HANDLE, "stopLoss")];
    expect(await ex.rollup.syncMarket(ex.wallet, "NSOL-PERP")).toBe(true);
    expect(pinned().map((entry) => entry.trigger)).toEqual(["stopLoss"]);
    const gone = ex.tracked().at(-1);
    expect(gone).toMatchObject({
      trigger: "takeProfit",
      secretHex: bytesToHex(ex.exitSecret("takeProfit")),
    });
    expect(gone?.pinned).toBeUndefined();
    expect(ex.ownFills([tapeFill(ex.exitSecret("takeProfit"), 900)])[0].exit).toBe("takeProfit");
  });

  it("pins no exit the exchange refused, and still names its secret", async () => {
    const refusedStop = exitWritten({
      status: RESULT_STATUS_CODE.refused,
      code: NEXT_PROGRAM_ERROR.exitInvalid,
    });
    const ex = exchange([refusedStop, exitWritten({ orderSeq: TP_HANDLE })]);
    await ex.rollup.placeOrder(ex.wallet, ORDER);
    const stop = ex.tracked().find((entry) => entry.trigger === "stopLoss");
    expect(stop).toBeDefined();
    expect(stop?.pinned).toBeUndefined();
    expect(ex.tracked().find((entry) => entry.trigger === "takeProfit")?.pinned).toBe(true);
  });

  it("forgets the exits of an order that was never sent", async () => {
    const ex = exchange(BOTH_SET, async () => {
      throw new Error("no connection");
    });
    const result = await ex.rollup.placeOrder(ex.wallet, ORDER);
    expect(result.status).toBe("rejected");
    expect(ex.tracked()).toEqual([]);
  });
});
