import { describe, expect, it } from "vitest";
import { loadCheckpoint, saveCheckpoint } from "@/lib/rollup/checkpointStore";
import { OrderKeyManager, REUSE_COOLDOWN_MS } from "@noirwire/orderbook";
import { orderKeysFromCheckpoint } from "@/lib/rollup/sdk";
import { keysOf, memoryStore, SEED } from "./support/rollupFixtures";

describe("order-key checkpoint persistence (0.3.0's OrderKeyManager.checkpoint/restore)", () => {
  it("round-trips a checkpoint for an owner address", () => {
    const store = memoryStore();
    const owner = "OwnerAddress333333333333333333333333333333";
    expect(loadCheckpoint(store, owner)).toBeNull();

    saveCheckpoint(store, owner, { indices: [0, 1, 2, 3], nextIndex: 4 });
    expect(loadCheckpoint(store, owner)).toEqual({ indices: [0, 1, 2, 3], nextIndex: 4 });

    // A later call (after a key swap) overwrites, not appends.
    saveCheckpoint(store, owner, { indices: [0, 1, 2, 5], nextIndex: 6 });
    expect(loadCheckpoint(store, owner)).toEqual({ indices: [0, 1, 2, 5], nextIndex: 6 });
  });

  it("keeps different owners' checkpoints separate", () => {
    const store = memoryStore();
    saveCheckpoint(store, "owner-a", { indices: [0, 1, 2, 3], nextIndex: 4 });
    saveCheckpoint(store, "owner-b", { indices: [10, 11, 12, 13], nextIndex: 14 });
    expect(loadCheckpoint(store, "owner-a")?.nextIndex).toBe(4);
    expect(loadCheckpoint(store, "owner-b")?.nextIndex).toBe(14);
  });

  it("returns null for malformed stored data rather than throwing", () => {
    const store = memoryStore();
    store.setItem("noirwire-terminal-rollup-checkpoint-owner-c", "not json");
    expect(loadCheckpoint(store, "owner-c")).toBeNull();
  });

  it("round-trips the cooling a reused-key checkpoint carries", () => {
    const store = memoryStore();
    const checkpoint = {
      indices: [4, 1, 2, 3],
      nextIndex: 5,
      cooling: [[0, 1_090_000]] as [number, number][],
      coolingFloor: [3, 1_050_000] as [number, number],
      recoveringUntil: 1_090_000,
    };
    saveCheckpoint(store, "owner-d", checkpoint);
    expect(loadCheckpoint(store, "owner-d")).toEqual(checkpoint);
  });

  it("loads a checkpoint saved before keys were reused, without cooling", () => {
    const store = memoryStore();
    store.setItem(
      "noirwire-terminal-rollup-checkpoint-owner-e",
      JSON.stringify({ indices: [0, 1, 2, 3], nextIndex: 4 }),
    );
    expect(loadCheckpoint(store, "owner-e")).toEqual({ indices: [0, 1, 2, 3], nextIndex: 4 });
  });

  it("rejects a checkpoint whose cooling is not made of index and time pairs", () => {
    const store = memoryStore();
    store.setItem(
      "noirwire-terminal-rollup-checkpoint-owner-f",
      JSON.stringify({ indices: [0, 1, 2, 3], nextIndex: 4, cooling: [["x"]] }),
    );
    expect(loadCheckpoint(store, "owner-f")).toBeNull();
  });

  it("keeps a key retired seconds before a reload out of use after it", () => {
    const store = memoryStore();
    let now = 1_000_000;
    const clock = { nowMs: () => now };
    const before = OrderKeyManager.fresh(SEED, clock);
    const first = before.take();
    before.confirm(first);
    const retired = first.replacementIndex === 4 ? 0 : -1;
    expect(retired).toBe(0);
    saveCheckpoint(store, "owner-g", before.checkpoint);

    now += 5_000;
    const view = { orderKeys: before.publicKeys };
    const after = orderKeysFromCheckpoint(
      SEED,
      view,
      loadCheckpoint(store, "owner-g"),
      undefined,
      clock,
    );
    const retiredKey = keysOf(SEED, [0])[0].toBase58();
    const handedOut = Array.from({ length: 4 }, () =>
      after.take().replacement.publicKey.toBase58(),
    );
    expect(handedOut).not.toContain(retiredKey);

    now += REUSE_COOLDOWN_MS;
    const later = orderKeysFromCheckpoint(
      SEED,
      view,
      loadCheckpoint(store, "owner-g"),
      undefined,
      clock,
    );
    expect(later.take().replacement.publicKey.toBase58()).toBe(retiredKey);
  });
});
