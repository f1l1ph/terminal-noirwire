import { describe, expect, it } from "vitest";
import { chainMarginAdapter, chainSessionAdapter } from "@/lib/trading/chainAdapters";
import { listedSessionUnder, sessionDecision } from "@/lib/trading/sessionOrders";
import { MARGIN_NOT_AVAILABLE } from "@/lib/trading/marginAdapter";
import { SESSION_NOT_AVAILABLE } from "@/lib/trading/sessionAdapter";
import type { ChainMarkets, TraderState } from "@/lib/trading/types";

const NOW = 1_800_000_000_000;
const CLOSED_LISTING = { open: false as const, opensAtMs: NOW + 3_600_000 };

const chain = (over: Partial<ChainMarkets["markets"][string]> = {}): ChainMarkets => ({
  markets: {
    "NSOL-PERP": {
      session: "open",
      funding: { ratePerHourPpm: 12.5, nextStepAtMs: NOW + 600_000, sessionOpen: true },
      positionCap: "4.000",
      openInterestCap: "90.000",
      settledAtMs: 0,
      windDownPrice: null,
      ...over,
    },
  },
  profitWaitSeconds: 3_600,
  isolatedMargin: true,
  sessions: true,
  exitLimit: 8,
});

const state = (over: Partial<TraderState> = {}): TraderState => ({
  trader: "owner",
  equity: "500",
  balances: {},
  positions: {
    "NSOL-PERP": {
      market: "NSOL-PERP",
      size: "2.000",
      entryPrice: "150.00",
      quote: "-300.000000",
      maintenanceMarginBps: 500,
    },
  },
  openOrders: [],
  marginModes: { "NSOL-PERP": { mode: "isolated", bucketMargin: "25.000000" } },
  freeDirectSlots: 3,
  ...over,
});

const NO_CALLS = {
  setMarginMode: async () => ({ ok: true as const }),
  moveIsolatedMargin: async () => ({ ok: true as const }),
  repayIsolatedDebt: async () => ({ ok: true as const }),
};

describe("the older closed check under the exchange's own session", () => {
  it("stands where the exchange states no session, or one that could not be read", () => {
    expect(listedSessionUnder(CLOSED_LISTING, null)).toEqual(CLOSED_LISTING);
    const unknown = { state: "unknown" as const, reopensAt: null, closesAt: null };
    expect(listedSessionUnder(CLOSED_LISTING, unknown)).toEqual(CLOSED_LISTING);
  });

  it("gives way where the exchange says the market is open or closed", () => {
    const closed = { state: "closed" as const, reopensAt: null, closesAt: null };
    const open = { state: "open" as const, reopensAt: null, closesAt: null };
    expect(listedSessionUnder(CLOSED_LISTING, closed)).toEqual({ open: true });
    expect(listedSessionUnder(CLOSED_LISTING, open)).toEqual({ open: true });
  });

  it("so a reduce-only order that closes a position goes through a market listed closed", () => {
    const closed = { state: "closed" as const, reopensAt: null, closesAt: null };
    expect(listedSessionUnder(CLOSED_LISTING, closed).open).toBe(true);
    expect(
      sessionDecision({
        state: closed,
        side: "sell",
        size: "2",
        reduceOnly: true,
        position: "2",
        now: NOW,
      }),
    ).toEqual({ kind: "allowed", session: "closed" });
  });
});

describe("the session adapter over the exchange's own markets", () => {
  it("is not available until the markets are read, or where sessions are switched off", () => {
    expect(chainSessionAdapter(null)).toBe(SESSION_NOT_AVAILABLE);
    expect(chainSessionAdapter({ ...chain(), sessions: false })).toBe(SESSION_NOT_AVAILABLE);
  });

  it("says a market is open or closed as its accounts state it", () => {
    expect(chainSessionAdapter(chain()).session("NSOL-PERP")).toEqual({
      state: "open",
      reopensAt: null,
      closesAt: null,
    });
    expect(chainSessionAdapter(chain({ session: "closed" })).session("NSOL-PERP")?.state).toBe(
      "closed",
    );
  });

  it("calls a market being closed for good closed, with its settlement price, sessions or not", () => {
    const closing = { state: "closed", reopensAt: null, closesAt: null, windDownPrice: "142.50" };
    expect(chainSessionAdapter(chain({ windDownPrice: "142.50" })).session("NSOL-PERP")).toEqual(
      closing,
    );
    const noSessions = { ...chain({ windDownPrice: "142.50" }), sessions: false };
    expect(chainSessionAdapter(noSessions).session("NSOL-PERP")).toEqual(closing);
  });

  it("calls a market the exchange never closes open, and has nothing for one it does not trade", () => {
    expect(chainSessionAdapter(chain({ session: null })).session("NSOL-PERP")?.state).toBe("open");
    expect(chainSessionAdapter(chain()).session("NBTC-PERP")).toBeNull();
  });
});

describe("the margin adapter over the account and the exchange's markets", () => {
  it("is not available until the markets are read, while every market is cross", () => {
    const cross = state({ marginModes: { "NSOL-PERP": { mode: "cross", bucketMargin: null } } });
    expect(chainMarginAdapter(null, cross, NO_CALLS)).toBe(MARGIN_NOT_AVAILABLE);
  });

  it("names a market held isolated before the markets are read, as the available figure counts it", () => {
    const adapter = chainMarginAdapter(null, state(), NO_CALLS);
    expect(adapter.marketMargin("NSOL-PERP")?.mode).toBe("isolated");
    expect(adapter.position("NSOL-PERP")?.bucketMargin).toBe("25.000000");
    expect(adapter.funding("NSOL-PERP")).toBeNull();
  });

  it("names a market held isolated while the exchange has margin modes switched off, and offers no switch on a cross one", () => {
    const off = { ...chain(), isolatedMargin: false };
    const adapter = chainMarginAdapter(off, state(), NO_CALLS);
    expect(adapter.marketMargin("NSOL-PERP")?.mode).toBe("isolated");
    expect(adapter.position("NSOL-PERP")?.mode).toBe("isolated");
    const cross = state({ marginModes: { "NSOL-PERP": { mode: "cross", bucketMargin: null } } });
    expect(chainMarginAdapter(off, cross, NO_CALLS).marketMargin("NSOL-PERP")).toBeNull();
  });

  it("gives a flat isolated market's own margin cash with its mode", () => {
    const flat = state({ positions: {} });
    expect(chainMarginAdapter(chain(), flat, NO_CALLS).marketMargin("NSOL-PERP")).toMatchObject({
      mode: "isolated",
      holdsPosition: false,
      bucketMargin: "25.000000",
    });
  });

  it("gives the market's funding from its extension", () => {
    const adapter = chainMarginAdapter(chain(), state(), NO_CALLS);
    expect(adapter.funding("NSOL-PERP")).toEqual({
      ratePerHourPpm: 12.5,
      nextStepAtMs: NOW + 600_000,
      sessionOpen: true,
    });
    expect(adapter.funding("NBTC-PERP")).toBeNull();
  });

  it("gives the market's margin mode with what locks it and the free slots", () => {
    const open = { orderId: "7", market: "NSOL-PERP" } as TraderState["openOrders"][number];
    const adapter = chainMarginAdapter(chain(), state({ openOrders: [open] }), NO_CALLS);
    expect(adapter.marketMargin("NSOL-PERP")).toEqual({
      mode: "isolated",
      holdsPosition: true,
      hasRestingOrder: true,
      hasExit: false,
      freeDirectSlots: 3,
      bucketMargin: "25.000000",
    });
  });

  it("says when the exits behind the lock are being read again after the position changed", () => {
    const rereading = state({
      positions: {},
      exitsHeld: { "NSOL-PERP": 1 },
      exitsChecking: { "NSOL-PERP": true },
    });
    expect(
      chainMarginAdapter(chain(), rereading, NO_CALLS).marketMargin("NSOL-PERP"),
    ).toMatchObject({ hasExit: true, exitsChecking: true });
  });

  it("gives an isolated position its bucket, size, cash flow and maintenance ratio", () => {
    const adapter = chainMarginAdapter(chain(), state(), NO_CALLS);
    expect(adapter.position("NSOL-PERP")).toEqual({
      mode: "isolated",
      bucketMargin: "25.000000",
      size: "2.000",
      quote: "-300.000000",
      maintenanceBps: 500,
    });
  });

  it("has no position figures while the bucket has not been read, and none in cross margin", () => {
    const unread = state({
      marginModes: { "NSOL-PERP": { mode: "isolated", bucketMargin: null } },
    });
    expect(chainMarginAdapter(chain(), unread, NO_CALLS).position("NSOL-PERP")).toBeNull();
    const cross = state({ marginModes: { "NSOL-PERP": { mode: "cross", bucketMargin: null } } });
    expect(chainMarginAdapter(chain(), cross, NO_CALLS).position("NSOL-PERP")?.mode).toBe("cross");
  });

  it("shows no margin mode where the exchange has margin modes switched off", () => {
    const off = { ...chain(), isolatedMargin: false };
    const adapter = chainMarginAdapter(off, state({ marginModes: undefined }), NO_CALLS);
    expect(adapter.marketMargin("NSOL-PERP")).toBeNull();
    expect(adapter.funding("NSOL-PERP")).not.toBeNull();
  });

  it("sends a mode change and a margin move through the calls it was given", async () => {
    const sent: unknown[] = [];
    const adapter = chainMarginAdapter(chain(), state(), {
      setMarginMode: async (market, mode) => {
        sent.push([market, mode]);
        return { ok: true };
      },
      moveIsolatedMargin: async (market, amount) => {
        sent.push([market, amount]);
        return { ok: false, reason: "No." };
      },
      repayIsolatedDebt: NO_CALLS.repayIsolatedDebt,
    });
    expect(await adapter.setMarginMode("NSOL-PERP", "cross")).toEqual({ ok: true });
    expect(await adapter.addMargin("NSOL-PERP", "5")).toEqual({ ok: false, reason: "No." });
    await adapter.removeMargin("NSOL-PERP", "5");
    expect(sent).toEqual([
      ["NSOL-PERP", "cross"],
      ["NSOL-PERP", "5"],
      ["NSOL-PERP", "-5"],
    ]);
  });
});
