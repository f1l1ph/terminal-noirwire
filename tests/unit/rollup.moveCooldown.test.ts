import { describe, expect, it, vi } from "vitest";
import { deviceOrderKeys, moveOrderKeysHere, type DeviceKeyDeps } from "@/lib/rollup/orderKeySetup";
import { REUSE_COOLDOWN_MS, type View } from "@/lib/rollup/sdk";
import { keysOf, SEED, STRANGER_SEED } from "./support/rollupFixtures";

const foreignView = async () =>
  ({
    orderKeys: keysOf(STRANGER_SEED, [0, 1, 2, 3]),
    seatRecorded: true,
  }) as unknown as View;

const depsFor = (
  seed: "existing" | "fresh",
  checkpoint: DeviceKeyDeps["checkpoint"],
): DeviceKeyDeps => ({
  ownerAddress: "owner",
  seeds: {
    load: async () => (seed === "existing" ? SEED : null),
    create: async () => SEED,
  },
  checkpoint,
  readView: foreignView,
  report: vi.fn(),
});

describe("how long a move to this device must wait", () => {
  it("is one reuse cooldown for a seed that existed with no checkpoint to say what it handed out", async () => {
    const device = await deviceOrderKeys(depsFor("existing", null));
    expect(device.held).toBe(false);
    expect(device.moveWaitMs).toBe(REUSE_COOLDOWN_MS);
  });

  it("is nothing for a seed made just now", async () => {
    const device = await deviceOrderKeys(depsFor("fresh", null));
    expect(device.moveWaitMs).toBe(0);
  });

  it("is one reuse cooldown even when a saved checkpoint exists, which may be behind", async () => {
    const device = await deviceOrderKeys(
      depsFor("existing", { indices: [96, 97, 98, 99], nextIndex: 100 }),
    );
    expect(device.moveWaitMs).toBe(REUSE_COOLDOWN_MS);
  }, 60_000);
});

describe("moving trading here waits out the cooldown before it installs", () => {
  const clock = () => {
    let now = 1_000_000;
    return {
      now: () => now,
      sleep: vi.fn(async (ms: number) => {
        now += ms;
      }),
      at: () => now,
    };
  };
  const view = () => ({ orderKeys: keysOf(STRANGER_SEED, [0, 1, 2, 3]) });

  it("sends nothing until the whole cooldown has passed, and counts it down", async () => {
    const time = clock();
    const started = time.at();
    const sentAfterMs: number[] = [];
    const seconds: number[] = [];
    const keys = (await deviceOrderKeys(depsFor("existing", null))).keys;
    let viewNow: Pick<View, "orderKeys"> = view();
    await moveOrderKeysHere({
      keys,
      install: async (replacement) => {
        sentAfterMs.push(time.at() - started);
        viewNow = { orderKeys: replacement.publicKeys };
      },
      readView: async () => viewNow as View,
      waitMs: REUSE_COOLDOWN_MS,
      onWait: (left) => seconds.push(left),
      now: time.now,
      sleep: time.sleep,
    });
    expect(sentAfterMs).toEqual([REUSE_COOLDOWN_MS]);
    expect(seconds[0]).toBe(REUSE_COOLDOWN_MS / 1000);
    expect(seconds.at(-1)).toBe(1);
    expect(seconds).toEqual([...seconds].sort((a, b) => b - a));
  });

  it("moves at once with no wait asked for", async () => {
    const time = clock();
    const keys = (await deviceOrderKeys(depsFor("fresh", null))).keys;
    const install = vi.fn(async () => {});
    await moveOrderKeysHere({
      keys,
      install,
      readView: async () => ({ orderKeys: keys.publicKeys }) as View,
      waitMs: 0,
      now: time.now,
      sleep: time.sleep,
    });
    expect(install).toHaveBeenCalledTimes(1);
    expect(time.sleep).not.toHaveBeenCalled();
  });
});
