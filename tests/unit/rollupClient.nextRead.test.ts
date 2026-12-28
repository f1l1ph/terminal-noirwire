import { describe, expect, it } from "vitest";
import { LAYOUT_WORD, NEXT_GATE } from "@/lib/rollup/sdkNext";
import {
  ALL_GATES,
  NEXT_WALLET,
  nextMarket,
  nextRead,
  nextSetup,
  nextView,
} from "./support/nextLayoutFixtures";
import { USDC } from "./support/rollupFixtures";

describe("the markets as the next layout's accounts state them", () => {
  it("lists each traded market's session, funding and caps by its listed id", async () => {
    const { rollup } = nextSetup();
    const chain = await rollup.chainMarkets(NEXT_WALLET);
    expect(chain?.profitWaitSeconds).toBe(3_600);
    expect(chain?.isolatedMargin).toBe(true);
    expect(chain?.markets["NSOL-PERP"]).toMatchObject({
      session: "open",
      funding: { ratePerHourPpm: 12.5, sessionOpen: true },
      positionCap: "4.000",
      openInterestCap: "90.000",
      settledAtMs: 0,
      windDownPrice: null,
    });
  });

  it("gives the settlement price of a market being closed, in the market's own price steps", async () => {
    const { rollup } = nextSetup({
      next: { readMarkets: async () => new Map([[0, nextMarket({ windDownPrice: 142_500n })]]) },
    });
    expect((await rollup.chainMarkets(NEXT_WALLET))?.markets["NSOL-PERP"]?.windDownPrice).toBe(
      "142.50",
    );
  });

  it("reads the markets again rather than keeping what the session was built on", async () => {
    const { rollup } = nextSetup({
      next: { readMarkets: async () => new Map([[0, nextMarket({ session: "closed" })]]) },
    });
    expect((await rollup.chainMarkets(NEXT_WALLET))?.markets["NSOL-PERP"]?.session).toBe("closed");
  });

  it("keeps the last markets it read when a read fails", async () => {
    const { rollup } = nextSetup({
      next: {
        readMarkets: async () => {
          throw new Error("down");
        },
      },
    });
    expect((await rollup.chainMarkets(NEXT_WALLET))?.markets["NSOL-PERP"]?.session).toBe("open");
  });

  it("is nothing on the current layout", async () => {
    const { rollup, session } = nextSetup({ word: LAYOUT_WORD.current });
    delete session.next;
    expect(await rollup.chainMarkets(NEXT_WALLET)).toBeNull();
  });
});

describe("the account's margin as the next layout's view states it", () => {
  it("names a held market cross with every other direct slot free", async () => {
    const { rollup } = nextSetup({ view: () => nextView(2_000n) });
    const state = await rollup.fetchState(NEXT_WALLET);
    expect(state.positions["NSOL-PERP"]?.size).toBe("2.000");
    expect(state.marginModes?.["NSOL-PERP"]).toEqual({ mode: "cross", bucketMargin: null });
    expect(state.freeDirectSlots).toBe(3);
  });

  it("names a market isolated with its bucket's cash when the view says so", async () => {
    const view = nextView(2_000n);
    const { rollup } = nextSetup({
      view: () => view,
      next: {
        readView: async () =>
          nextRead(view, { isolatedMask: 1, bucketCash: { marketId: 0, cash: 25n * USDC } }),
      },
    });
    const state = await rollup.fetchState(NEXT_WALLET);
    expect(state.marginModes?.["NSOL-PERP"]).toEqual({
      mode: "isolated",
      bucketMargin: "25.000000",
    });
  });

  it("says the bucket's cash is not known while the view last read another market", async () => {
    const view = nextView(2_000n);
    const { rollup } = nextSetup({
      view: () => view,
      next: { readView: async () => nextRead(view, { isolatedMask: 1 }) },
    });
    const state = await rollup.fetchState(NEXT_WALLET);
    expect(state.marginModes?.["NSOL-PERP"]).toEqual({ mode: "isolated", bucketMargin: null });
  });

  it("calls the margin unreadable while positions sit beyond the view's own slots", async () => {
    const view = nextView(2_000n);
    const { rollup } = nextSetup({
      view: () => view,
      next: { readView: async () => nextRead(view, { pooledPositions: 2 }) },
    });
    const state = await rollup.fetchState(NEXT_WALLET);
    expect(state.exposureUnreadable).toBe(true);
  });

  it("names each market's mode by the stored byte while the program has margin modes switched off", async () => {
    const view = nextView(2_000n);
    const switchedOff = ALL_GATES & ~NEXT_GATE.isolatedMargin;
    const cross = nextSetup({ view: () => view, gates: switchedOff });
    expect((await cross.rollup.fetchState(NEXT_WALLET)).marginModes?.["NSOL-PERP"]).toEqual({
      mode: "cross",
      bucketMargin: null,
    });
    const isolated = nextSetup({
      view: () => view,
      gates: switchedOff,
      next: {
        readView: async () =>
          nextRead(view, { isolatedMask: 1, bucketCash: { marketId: 0, cash: 25n * USDC } }),
      },
    });
    expect((await isolated.rollup.fetchState(NEXT_WALLET)).marginModes?.["NSOL-PERP"]).toEqual({
      mode: "isolated",
      bucketMargin: "25.000000",
    });
  });
});
