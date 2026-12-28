import { describe, expect, it } from "vitest";
import {
  loadTrackedSecrets,
  pinExitSecrets,
  releaseGoneExits,
  trackExitSecrets,
  trackSecret,
  unpinTriggerSecrets,
  untrackSecret,
  type TrackedOrderSecret,
} from "@/lib/rollup/secretStore";
import { ownerDataKeys } from "@/lib/wallet/index";
import { memoryStore } from "./support/rollupFixtures";

const OWNER = "owner-address";

const secret = (n: number) => new Uint8Array(16).fill(n);

describe("tracked order secrets", () => {
  it("keeps only the newest unpinned secrets past the cap", () => {
    const storage = memoryStore();
    for (let n = 1; n <= 25; n++) trackSecret(storage, OWNER, "NSOL-PERP", secret(n));
    const kept = loadTrackedSecrets(storage, OWNER);
    expect(kept).toHaveLength(20);
    expect(kept[0].secretHex).toBe("06".repeat(16));
  });

  it("never evicts a pinned trigger secret, however many orders follow", () => {
    const storage = memoryStore();
    trackSecret(storage, OWNER, "NSOL-PERP", secret(200), "stopLoss");
    for (let n = 1; n <= 40; n++) trackSecret(storage, OWNER, "NSOL-PERP", secret(n));
    const kept = loadTrackedSecrets(storage, OWNER);
    expect(kept.find((entry) => entry.pinned)?.secretHex).toBe("c8".repeat(16));
    expect(kept.filter((entry) => !entry.pinned).length).toBeLessThanOrEqual(19);
    expect(kept).toHaveLength(20);
  });

  it("drops the oldest unpinned first and still leaves room for orders when many are pinned", () => {
    const storage = memoryStore();
    for (let n = 1; n <= 22; n++) {
      trackSecret(storage, OWNER, `M${n}`, secret(n), n % 2 ? "takeProfit" : "stopLoss");
    }
    trackSecret(storage, OWNER, "ORDER", secret(99));
    const kept = loadTrackedSecrets(storage, OWNER);
    expect(kept.filter((entry) => entry.pinned)).toHaveLength(22);
    expect(kept.some((entry) => entry.market === "ORDER")).toBe(true);
  });

  it("unpins a trigger's secret, keeping the one that replaced it", () => {
    const storage = memoryStore();
    trackSecret(storage, OWNER, "NSOL-PERP", secret(1), "takeProfit");
    trackSecret(storage, OWNER, "NSOL-PERP", secret(2), "takeProfit");
    trackSecret(storage, OWNER, "NSOL-PERP", secret(3), "stopLoss");
    unpinTriggerSecrets(storage, OWNER, "NSOL-PERP", "takeProfit", secret(2));
    const kept = loadTrackedSecrets(storage, OWNER);
    expect(kept.map((entry) => Boolean(entry.pinned))).toEqual([true, true, false]);
    expect(kept[2]).toEqual({
      market: "NSOL-PERP",
      secretHex: "01".repeat(16),
      placedAtMs: kept[2].placedAtMs,
      trigger: "takeProfit",
    });
    unpinTriggerSecrets(storage, OWNER, "NSOL-PERP", "stopLoss");
    expect(loadTrackedSecrets(storage, OWNER).filter((entry) => entry.pinned)).toHaveLength(1);
  });

  it("keeps a trigger that has just gone for as long as a new order, so a fill it fired stays known", () => {
    const storage = memoryStore();
    trackSecret(storage, OWNER, "NSOL-PERP", secret(200), "stopLoss");
    for (let n = 1; n <= 19; n++) trackSecret(storage, OWNER, "NSOL-PERP", secret(n));
    unpinTriggerSecrets(storage, OWNER, "NSOL-PERP", "stopLoss");
    for (let n = 20; n <= 38; n++) trackSecret(storage, OWNER, "NSOL-PERP", secret(n));
    const kept = loadTrackedSecrets(storage, OWNER);
    expect(kept).toHaveLength(20);
    expect(kept[0]).toMatchObject({ secretHex: "c8".repeat(16), trigger: "stopLoss" });
  });

  it("tracks an order's exits named for their kind, and pins each once the exchange holds it", () => {
    const storage = memoryStore();
    trackSecret(storage, OWNER, "NSOL-PERP", secret(1));
    trackExitSecrets(storage, OWNER, "NSOL-PERP", [
      { kind: "takeProfit", secret: secret(2) },
      { kind: "stopLoss", secret: secret(3) },
    ]);
    const tracked = loadTrackedSecrets(storage, OWNER);
    expect(tracked.map((entry) => entry.trigger)).toEqual([undefined, "takeProfit", "stopLoss"]);
    expect(tracked.some((entry) => entry.pinned)).toBe(false);

    pinExitSecrets(storage, OWNER, [{ secret: secret(2), handle: 11n }], 5_000);
    const take = loadTrackedSecrets(storage, OWNER)[1];
    expect(take).toMatchObject({ pinned: true, handle: "11", heldAtMs: 5_000 });
    for (let n = 10; n <= 40; n++) trackSecret(storage, OWNER, "NSOL-PERP", secret(n));
    expect(loadTrackedSecrets(storage, OWNER)[0].secretHex).toBe("02".repeat(16));
  });

  it("releases an exit only once a list begun after the exchange held it no longer holds it", () => {
    const storage = memoryStore();
    trackExitSecrets(storage, OWNER, "NSOL-PERP", [
      { kind: "takeProfit", secret: secret(2) },
      { kind: "stopLoss", secret: secret(3) },
    ]);
    pinExitSecrets(
      storage,
      OWNER,
      [
        { secret: secret(2), handle: 11n },
        { secret: secret(3), handle: 12n },
      ],
      5_000,
    );
    trackSecret(storage, OWNER, "NSOL-PERP", secret(4));
    const pinnedHandles = () =>
      loadTrackedSecrets(storage, OWNER)
        .filter((entry) => entry.pinned)
        .map((entry) => entry.handle);

    releaseGoneExits(storage, OWNER, "NSOL-PERP", [], 4_999);
    releaseGoneExits(storage, OWNER, "OTHER-PERP", [], 6_000);
    expect(pinnedHandles()).toEqual(["11", "12"]);

    releaseGoneExits(storage, OWNER, "NSOL-PERP", [12n], 6_000);
    expect(pinnedHandles()).toEqual(["12"]);
    const last = loadTrackedSecrets(storage, OWNER).at(-1);
    expect(last).toEqual({
      market: "NSOL-PERP",
      secretHex: "02".repeat(16),
      placedAtMs: last?.placedAtMs,
      trigger: "takeProfit",
    });
  });

  it("forgets an order's secret and its exits' together", () => {
    const storage = memoryStore();
    trackSecret(storage, OWNER, "NSOL-PERP", secret(1));
    trackExitSecrets(storage, OWNER, "NSOL-PERP", [{ kind: "takeProfit", secret: secret(2) }]);
    untrackSecret(storage, OWNER, secret(1), secret(2));
    expect(loadTrackedSecrets(storage, OWNER)).toEqual([]);
  });

  it("loads entries stored before pinning existed", () => {
    const storage = memoryStore();
    const old: TrackedOrderSecret[] = [
      { market: "NSOL-PERP", secretHex: "01".repeat(16), placedAtMs: 1 },
    ];
    storage.setItem(ownerDataKeys.orderSecrets(OWNER), JSON.stringify(old));
    expect(loadTrackedSecrets(storage, OWNER)).toEqual(old);
    trackSecret(storage, OWNER, "NSOL-PERP", secret(2));
    expect(loadTrackedSecrets(storage, OWNER)).toHaveLength(2);
  });
});
