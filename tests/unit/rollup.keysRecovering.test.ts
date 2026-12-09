import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, type Connection } from "@solana/web3.js";

const inner = vi.hoisted(() => ({ placeOrder: vi.fn() }));

vi.mock("@noirwire/orderbook", async () => {
  const actual = await vi.importActual<typeof import("@noirwire/orderbook")>("@noirwire/orderbook");
  class FakeTraderClient {
    placeOrder = inner.placeOrder;
  }
  return { ...actual, TraderClient: FakeTraderClient };
});

import { OrderKeyManager, OrderKeysRecovering } from "@noirwire/orderbook";
import { loadCheckpoint, saveCheckpoint } from "@/lib/rollup/checkpointStore";
import { cancelErrorToResult, thrownToResult, transferErrorToResult } from "@/lib/rollup/outcome";
import { triggerErrorToResult } from "@/lib/rollup/triggerOutcome";
import { keysRecoveringText } from "@/lib/rollup/recovering";
import { TraderClient } from "@/lib/rollup/sdk";
import { userMessage } from "@/lib/userMessage";
import { keysOf, memoryStore, SEED } from "./support/rollupFixtures";

const NOW = 5_000_000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  inner.placeOrder.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("keys that are still getting ready", () => {
  it("a manager rebuilt from the view refuses take() with the typed error", () => {
    const keys = OrderKeyManager.fromView(SEED, { orderKeys: keysOf(SEED, [0, 1, 2, 3]) });
    expect(keys.recovering).toBe(true);
    expect(() => keys.take()).toThrow(OrderKeysRecovering);
  });

  it("is told to the trader in plain words with a countdown, nothing sent", () => {
    const error = new OrderKeysRecovering(NOW + 42_000);
    const expected =
      "Your order keys are getting ready on this device. Trading opens in about 42 seconds. Nothing was sent.";
    expect(keysRecoveringText(NOW + 42_000, NOW)).toBe(expected);
    expect(thrownToResult(error)).toMatchObject({ status: "rejected", reason: expected });
    expect(cancelErrorToResult(error, NOW)).toEqual({ cancelled: 0, reason: expected });
    expect(transferErrorToResult(error, NOW)).toEqual({ kind: "error", message: expected });
    expect(triggerErrorToResult(error, NOW)).toEqual({ kind: "refused", reason: expected });
    expect(userMessage(error)).toMatchObject({ text: expected, known: true });
  });

  it("counts a last fraction of a second as one second", () => {
    expect(keysRecoveringText(NOW + 200, NOW)).toContain("about 1 second.");
  });

  it("keeps a recovery in progress through the stored checkpoint", () => {
    const store = memoryStore();
    const keys = OrderKeyManager.fromView(SEED, { orderKeys: keysOf(SEED, [0, 1, 2, 3]) });
    saveCheckpoint(store, "owner-r", keys.checkpoint);
    const loaded = loadCheckpoint(store, "owner-r");
    expect(loaded?.recoveringUntil).toBe(keys.checkpoint.recoveringUntil);
    expect(loaded?.recoveringUntil).toBeGreaterThan(NOW);
  });
});

describe("the client's automatic retry", () => {
  const client = (keys: { waitUntilReady: () => Promise<void> }) =>
    new TraderClient(
      {} as Connection,
      {} as Connection,
      Keypair.generate().publicKey,
      keys as unknown as OrderKeyManager,
      Keypair.generate().publicKey,
    );
  const order = {
    side: 0,
    orderType: 0,
    price: 1n,
    size: 1n,
    reduceOnly: false,
  };

  it("waits out a short recovery and sends the order once more", async () => {
    const waitUntilReady = vi.fn(async () => {});
    inner.placeOrder
      .mockRejectedValueOnce(new OrderKeysRecovering(NOW + 3_000))
      .mockResolvedValueOnce({ placed: true });
    await expect(client({ waitUntilReady }).placeOrder(0, order)).resolves.toEqual({
      placed: true,
    });
    expect(waitUntilReady).toHaveBeenCalledTimes(1);
    expect(inner.placeOrder).toHaveBeenCalledTimes(2);
  });

  it("hands a long recovery back to be shown, without waiting", async () => {
    const waitUntilReady = vi.fn(async () => {});
    const error = new OrderKeysRecovering(NOW + 80_000);
    inner.placeOrder.mockRejectedValue(error);
    await expect(client({ waitUntilReady }).placeOrder(0, order)).rejects.toBe(error);
    expect(waitUntilReady).not.toHaveBeenCalled();
    expect(inner.placeOrder).toHaveBeenCalledTimes(1);
  });
});
