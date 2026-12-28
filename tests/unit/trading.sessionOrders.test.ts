import { describe, expect, it } from "vitest";
import { opensAtText } from "@/lib/market-data/session";
import type { MarketSessionState } from "@/lib/trading/sessionAdapter";
import {
  closedTagText,
  sessionDecision,
  sessionNoticeText,
  windDownText,
  type SessionDecisionInput,
} from "@/lib/trading/sessionOrders";

const NOW = new Date(2026, 11, 23, 10, 0).getTime();
const REOPENS = NOW + 4 * 3_600_000;

const CLOSED: MarketSessionState = { state: "closed", reopensAt: REOPENS, closesAt: null };
const OPEN: MarketSessionState = { state: "open", reopensAt: null, closesAt: null };
const UNKNOWN: MarketSessionState = { state: "unknown", reopensAt: null, closesAt: null };

function input(overrides: Partial<SessionDecisionInput>): SessionDecisionInput {
  return {
    state: CLOSED,
    side: "sell",
    size: "1",
    reduceOnly: true,
    position: "2",
    now: NOW,
    ...overrides,
  };
}

describe("sessionDecision", () => {
  it("lets any order through while the market is open", () => {
    const decision = sessionDecision(
      input({ state: OPEN, side: "buy", reduceOnly: false, position: null }),
    );
    expect(decision).toEqual({ kind: "allowed", session: "open" });
  });

  it("lets an order through when the state is unknown, without calling it open", () => {
    const decision = sessionDecision(input({ state: UNKNOWN, side: "buy", reduceOnly: false }));
    expect(decision).toEqual({ kind: "allowed", session: "unknown" });
  });

  it("lets an order through when there is no state at all", () => {
    expect(sessionDecision(input({ state: null }))).toEqual({ kind: "allowed", session: "open" });
  });

  it("refuses an opening order with no position, and says when it reopens", () => {
    const decision = sessionDecision(input({ side: "buy", reduceOnly: false, position: null }));
    expect(decision.kind).toBe("refused");
    if (decision.kind === "refused") {
      expect(decision.reason).toContain("Market closed.");
      expect(decision.reason).toContain(opensAtText(REOPENS, NOW));
    }
  });

  it("refuses an order on the same side as the position", () => {
    const decision = sessionDecision(input({ side: "buy", reduceOnly: true, position: "2" }));
    expect(decision.kind).toBe("refused");
    if (decision.kind === "refused") expect(decision.reason).toContain("reduces your position");
  });

  it("allows a reduce-only order on the opposite side, no larger than the position", () => {
    expect(sessionDecision(input({ side: "sell", size: "2", position: "2" }))).toEqual({
      kind: "allowed",
      session: "closed",
    });
    expect(sessionDecision(input({ side: "buy", size: "0.5", position: "-1.5" }))).toEqual({
      kind: "allowed",
      session: "closed",
    });
  });

  it("allows an empty size on a reduce-only closing order", () => {
    expect(sessionDecision(input({ size: "" })).kind).toBe("allowed");
  });

  it("asks for reduce-only when a closing order is not marked reduce-only", () => {
    const decision = sessionDecision(input({ reduceOnly: false, size: "1" }));
    expect(decision).toMatchObject({ kind: "reduceOnly", maxSize: "2" });
  });

  it("names the largest size when a reduce-only order is bigger than the position", () => {
    const decision = sessionDecision(input({ size: "3", position: "-2.5", side: "buy" }));
    expect(decision).toMatchObject({ kind: "reduceOnly", maxSize: "2.5" });
    if (decision.kind === "reduceOnly") expect(decision.reason).toContain("2.5");
  });

  it("treats a zero position as no position", () => {
    expect(sessionDecision(input({ position: "0" })).kind).toBe("refused");
  });

  it("says the reopening is not known when the state has no time", () => {
    const decision = sessionDecision(
      input({ state: { state: "closed", reopensAt: null, closesAt: null }, position: null }),
    );
    expect(decision.kind).toBe("refused");
    if (decision.kind === "refused") expect(decision.reason).not.toContain("Reopens");
  });
});

describe("sessionNoticeText", () => {
  it("says closed and when it reopens", () => {
    const text = sessionNoticeText(CLOSED, NOW);
    expect(text).toBe(`Market closed. Reopens ${opensAtText(REOPENS, NOW)}.`);
  });

  it("says only closed when no reopening time is known", () => {
    expect(sessionNoticeText({ ...CLOSED, reopensAt: null }, NOW)).toBe("Market closed.");
  });

  it("says nothing for an open market or no state", () => {
    expect(sessionNoticeText(OPEN, NOW)).toBeNull();
    expect(sessionNoticeText(null, NOW)).toBeNull();
  });

  it("admits it does not know for an unknown state, and never says open", () => {
    const text = sessionNoticeText(UNKNOWN, NOW);
    expect(text).not.toBeNull();
    expect(text).not.toMatch(/\bis open\b/i);
  });
});

describe("closedTagText", () => {
  const listedOpen = { open: true } as const;
  const listedClosed = { open: false, opensAtMs: REOPENS } as const;

  const tag = `Closed until ${opensAtText(REOPENS, NOW)}`;

  it("follows the listed session while no state is available", () => {
    expect(closedTagText(listedClosed, null, NOW)).toBe(tag);
    expect(closedTagText(listedOpen, null, NOW)).toBeNull();
  });

  it("shows the closed tag from the state, once", () => {
    expect(closedTagText(listedOpen, CLOSED, NOW)).toBe(tag);
    expect(closedTagText(listedClosed, CLOSED, NOW)).toBe(tag);
  });

  it("lets an open state win over a listed closure", () => {
    expect(closedTagText(listedClosed, OPEN, NOW)).toBeNull();
  });

  it("keeps the listed closure when the state is unknown", () => {
    expect(closedTagText(listedClosed, UNKNOWN, NOW)).toBe(tag);
  });
});

describe("a market being closed for good", () => {
  const CLOSING: MarketSessionState = {
    state: "closed",
    reopensAt: null,
    closesAt: null,
    windDownPrice: "142.50",
  };
  const LINE = "This market is being closed. Your position will be settled at 142.50.";

  it("shows one plain line wherever its status is shown", () => {
    expect(windDownText("142.50")).toBe(LINE);
    expect(sessionNoticeText(CLOSING, NOW)).toBe(LINE);
    expect(closedTagText({ open: true }, CLOSING, NOW)).toBe(LINE);
    expect(closedTagText({ open: false, opensAtMs: REOPENS }, CLOSING, NOW)).toBe(LINE);
  });

  it("takes no order at all, not even one that reduces the position", () => {
    const decision = sessionDecision(input({ state: CLOSING }));
    expect(decision).toEqual({ kind: "refused", reason: LINE, rule: LINE });
  });
});
