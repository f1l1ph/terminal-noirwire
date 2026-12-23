import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchCurve } from "@/lib/market-data/client";
import {
  CURVE_POLL_MS,
  DEFAULT_CURVE_MAX_AGE_MS,
  currentCurve,
  curvePollDelayMs,
  readCurve,
  receiveCurve,
  receivePushedCurve,
  type HeldCurve,
  type PriceCurve,
} from "@/lib/market-data/curve";
import { MarketDataStore } from "@/lib/market-data/store";
import { toFixedPoint } from "@/lib/trading/decimal";
import { wsMessageSchema, type CurveResponse, type WireCurve } from "@/lib/sim-api/schema";

const fp = toFixedPoint;

function wire(overrides: Partial<WireCurve> = {}): WireCurve {
  return {
    market: "NSOL-PERP",
    sequence: 5,
    referencePrice: "150.000000",
    reason: null,
    bids: [{ price: "149.920000", size: "0.333000" }],
    asks: [{ price: "150.080000", size: "0.333000" }],
    ...overrides,
  };
}

function answer(overrides: Partial<CurveResponse> = {}): CurveResponse {
  return {
    network: "devnet",
    simulated: true,
    ...wire(),
    stale: false,
    maxAgeMs: 10_000,
    ...overrides,
  };
}

function held(curve: PriceCurve, confirmedAtMs = 0, overrides: Partial<HeldCurve> = {}): HeldCurve {
  return { curve, confirmedAtMs, maxAgeMs: 10_000, stale: false, ...overrides };
}

const CURVE = readCurve(wire())!;

afterEach(() => vi.unstubAllGlobals());

describe("reading a curve from the service", () => {
  it("puts each side best price first, whatever order it came in", () => {
    const curve = readCurve(
      wire({
        bids: [
          { price: "149.84", size: "1" },
          { price: "149.92", size: "1" },
        ],
        asks: [
          { price: "150.16", size: "1" },
          { price: "150.08", size: "1" },
        ],
      }),
    );
    expect(curve?.bids.map((level) => level.price)).toEqual([fp("149.92"), fp("149.84")]);
    expect(curve?.asks.map((level) => level.price)).toEqual([fp("150.08"), fp("150.16")]);
  });

  it("drops a level with no size or no price", () => {
    const curve = readCurve(
      wire({
        asks: [
          { price: "150.08", size: "0" },
          { price: "0", size: "1" },
          { price: "150.16", size: "1" },
        ],
      }),
    );
    expect(curve?.asks).toEqual([{ price: fp("150.16"), size: fp("1") }]);
  });

  it("is nothing when a figure in it is not a number", () => {
    expect(readCurve(wire({ referencePrice: "NaN" }))).toBeNull();
    expect(readCurve(wire({ asks: [{ price: "1e3", size: "1" }] }))).toBeNull();
  });

  it("has no reference price where the service sends none or zero", () => {
    expect(readCurve(wire({ referencePrice: null }))?.referencePrice).toBeNull();
    expect(readCurve(wire({ referencePrice: "0" }))?.referencePrice).toBeNull();
  });
});

describe("the curve to price from", () => {
  it("is the held curve while it is within its age limit, up to the limit itself", () => {
    expect(currentCurve(held(CURVE, 1_000), 11_000)).toBe(CURVE);
  });

  it("is none once this browser has not had it confirmed for longer than the limit", () => {
    expect(currentCurve(held(CURVE, 1_000), 11_001)).toBeNull();
  });

  it("is none when the service called it stale, however recently it answered", () => {
    expect(currentCurve(held(CURVE, 1_000, { stale: true }), 1_000)).toBeNull();
  });

  it("is none when nothing is held", () => {
    expect(currentCurve(null, 0)).toBeNull();
    expect(currentCurve(undefined, 0)).toBeNull();
  });

  it("is none while the maker gives a reason for showing no prices", () => {
    const closed = readCurve(wire({ reason: "market-closed", bids: [], asks: [] }))!;
    expect(currentCurve(held(closed), 0)).toBeNull();
    const reasonWithLevels = readCurve(wire({ reason: "paused" }))!;
    expect(currentCurve(held(reasonWithLevels), 0)).toBeNull();
  });

  it("is none with no level on either side, and the curve with one side still shown", () => {
    const empty = readCurve(wire({ bids: [], asks: [] }))!;
    expect(currentCurve(held(empty), 0)).toBeNull();
    const oneSided = readCurve(wire({ bids: [] }))!;
    expect(currentCurve(held(oneSided), 0)).toBe(oneSided);
  });

  it("is none while an ask sits below the live mark or a bid above it, and the curve with the mark between them", () => {
    expect(currentCurve(held(CURVE), 0, fp("150.09"))).toBeNull();
    expect(currentCurve(held(CURVE), 0, fp("149.91"))).toBeNull();
    expect(currentCurve(held(CURVE), 0, fp("150.08"))).toBe(CURVE);
    expect(currentCurve(held(CURVE), 0, fp("149.92"))).toBe(CURVE);
    expect(currentCurve(held(CURVE), 0, null)).toBe(CURVE);
  });

  it("is none when its best bid is at or above its best ask", () => {
    const touching = readCurve(wire({ bids: [{ price: "150.08", size: "1" }] }))!;
    expect(currentCurve(held(touching), 0)).toBeNull();
    const crossed = readCurve(wire({ bids: [{ price: "150.10", size: "1" }] }))!;
    expect(currentCurve(held(crossed), 0)).toBeNull();
  });
});

describe("a new curve arriving", () => {
  it("replaces the held one and restarts its age", () => {
    const next = readCurve(wire({ sequence: 6 }))!;
    const result = receiveCurve(
      held(CURVE, 0),
      { curve: next, stale: false, maxAgeMs: 10_000 },
      7_000,
    );
    expect(result?.curve).toBe(next);
    expect(result?.confirmedAtMs).toBe(7_000);
  });

  it("with the same sequence confirms the held one", () => {
    const result = receiveCurve(
      held(CURVE, 0),
      { curve: CURVE, stale: false, maxAgeMs: 10_000 },
      9_000,
    );
    expect(currentCurve(result, 18_000)).toBe(CURVE);
  });

  it("with a lower sequence leaves no curve, and the next one after that is taken", () => {
    const older = readCurve(wire({ sequence: 4 }))!;
    const dropped = receiveCurve(held(CURVE), { curve: older, stale: false, maxAgeMs: 10_000 }, 1);
    expect(dropped).toBeNull();
    const restarted = readCurve(wire({ sequence: 1 }))!;
    expect(
      receiveCurve(dropped, { curve: restarted, stale: false, maxAgeMs: 10_000 }, 2)?.curve,
    ).toBe(restarted);
  });

  it("pushed over the websocket keeps the limit the service last stated, or its default", () => {
    expect(
      receivePushedCurve(held(CURVE, 0, { maxAgeMs: 4_000 }), wire({ sequence: 6 }), 1)?.maxAgeMs,
    ).toBe(4_000);
    expect(receivePushedCurve(null, wire(), 1)?.maxAgeMs).toBe(DEFAULT_CURVE_MAX_AGE_MS);
  });

  it("pushed over the websocket is never stale on arrival", () => {
    const stale = held(CURVE, 0, { stale: true });
    expect(receivePushedCurve(stale, wire({ sequence: 6 }), 1)?.stale).toBe(false);
  });
});

describe("how often the curve is asked for", () => {
  it("is every five seconds while the service answers, and backs off to a minute while it does not", () => {
    expect(curvePollDelayMs(0)).toBe(CURVE_POLL_MS);
    expect(curvePollDelayMs(1)).toBe(10_000);
    expect(curvePollDelayMs(2)).toBe(20_000);
    expect(curvePollDelayMs(10)).toBe(60_000);
  });

  it("is quicker than the age limit, so an unchanged curve is confirmed before it goes stale", () => {
    expect(CURVE_POLL_MS).toBeLessThan(DEFAULT_CURVE_MAX_AGE_MS);
  });
});

describe("the market data store's curves", () => {
  function storeAt(times: number[]): MarketDataStore {
    let at = 0;
    return new MarketDataStore(() => times[Math.min(at++, times.length - 1)]);
  }

  it("holds an answer for the market it was asked for and drops it when the service has none", () => {
    const store = storeAt([1_000]);
    store.setCurve("NSOL-PERP", answer());
    const kept = store.getState().curvesByMarket["NSOL-PERP"];
    expect(currentCurve(kept, 1_000)?.sequence).toBe(5);
    store.setCurve("NSOL-PERP", null);
    expect(store.getState().curvesByMarket["NSOL-PERP"]).toBeUndefined();
  });

  it("ignores an answer about another market", () => {
    const store = storeAt([1_000]);
    store.setCurve("NBTC-PERP", answer());
    expect(store.getState().curvesByMarket).toEqual({});
  });

  it("holds a stale answer as no curve to price from", () => {
    const store = storeAt([1_000]);
    store.setCurve("NSOL-PERP", answer({ stale: true }));
    expect(currentCurve(store.getState().curvesByMarket["NSOL-PERP"], 1_000)).toBeNull();
  });

  it("takes a pushed curve, and drops the held one when a push goes backwards", () => {
    const store = storeAt([1_000, 2_000]);
    store.applyMessage({ type: "curve", ...wire({ sequence: 9 }) });
    expect(store.getState().curvesByMarket["NSOL-PERP"]?.confirmedAtMs).toBe(1_000);
    store.applyMessage({ type: "curve", ...wire({ sequence: 3 }) });
    expect(store.getState().curvesByMarket["NSOL-PERP"]).toBeUndefined();
  });

  it("keeps a newer pushed curve when an older answer arrives late", () => {
    const store = storeAt([1_000, 2_000]);
    store.applyMessage({ type: "curve", ...wire({ sequence: 9 }) });
    store.setCurve("NSOL-PERP", answer({ sequence: 8 }));
    expect(currentCurve(store.getState().curvesByMarket["NSOL-PERP"], 2_000)?.sequence).toBe(9);
  });

  it("takes an older answer as a restart once the held curve is past its limit or called stale", () => {
    const aged = storeAt([1_000, 11_001]);
    aged.applyMessage({ type: "curve", ...wire({ sequence: 9 }) });
    aged.setCurve("NSOL-PERP", answer({ sequence: 2 }));
    expect(aged.getState().curvesByMarket["NSOL-PERP"]).toBeUndefined();

    const called = storeAt([1_000, 2_000]);
    called.setCurve("NSOL-PERP", answer({ sequence: 9, stale: true }));
    called.setCurve("NSOL-PERP", answer({ sequence: 2 }));
    expect(called.getState().curvesByMarket["NSOL-PERP"]).toBeUndefined();
  });

  it("does not notify anyone when there was nothing to drop", () => {
    const store = storeAt([1_000]);
    let notified = 0;
    store.subscribe(() => (notified += 1));
    store.setCurve("NSOL-PERP", null);
    expect(notified).toBe(0);
  });
});

describe("asking the service for a curve", () => {
  function answering(status: number, body: unknown) {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(body), { status }));
  }

  it("reads a published curve", async () => {
    answering(200, answer());
    expect((await fetchCurve("https://sim.example", "NSOL-PERP"))?.sequence).toBe(5);
  });

  it("is nothing from a service that has published none yet (503)", async () => {
    answering(503, { error: "no curve has been published yet" });
    expect(await fetchCurve("https://sim.example", "NSOL-PERP")).toBeNull();
  });

  it("fails with the status from a service that has no curve route (404)", async () => {
    answering(404, { message: "Route GET:/v1/curve not found" });
    await expect(fetchCurve("https://sim.example", "NSOL-PERP")).rejects.toMatchObject({
      status: 404,
    });
  });

  it("fails on any other refusal or a malformed answer, so the caller asks again later", async () => {
    answering(500, { error: "boom" });
    await expect(fetchCurve("https://sim.example", "NSOL-PERP")).rejects.toThrow();
    answering(200, { ...answer(), maxAgeMs: "soon" });
    await expect(fetchCurve("https://sim.example", "NSOL-PERP")).rejects.toThrow();
  });

  it("names the market in the request", async () => {
    let asked = "";
    vi.stubGlobal("fetch", async (url: string) => {
      asked = url;
      return new Response(JSON.stringify(answer()), { status: 200 });
    });
    await fetchCurve("https://sim.example", "NSOL-PERP");
    expect(asked).toBe("https://sim.example/v1/curve?market=NSOL-PERP");
  });
});

describe("the curve message on the stream", () => {
  it("is read, and refused when its sequence is not a whole number", () => {
    expect(wsMessageSchema.safeParse({ type: "curve", ...wire() }).success).toBe(true);
    expect(wsMessageSchema.safeParse({ type: "curve", ...wire({ sequence: 1.5 }) }).success).toBe(
      false,
    );
  });
});
