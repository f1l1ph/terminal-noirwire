import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MarketDataRequestError } from "@/lib/market-data/client";
import { pollCurve } from "@/lib/market-data/curvePoll";
import type { CurveResponse } from "@/lib/sim-api/schema";

const ANSWER = { market: "NSOL-PERP", sequence: 1 } as CurveResponse;

function start(ask: () => Promise<CurveResponse | null>) {
  const onAnswer = vi.fn();
  const onNotOffered = vi.fn();
  const stop = pollCurve({ ask, onAnswer, onNotOffered });
  return { onAnswer, onNotOffered, stop };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("asking for the curve again", () => {
  it("asks every five seconds while curves arrive", async () => {
    const ask = vi.fn().mockResolvedValue(ANSWER);
    const { stop } = start(ask);
    await vi.advanceTimersByTimeAsync(0);
    expect(ask).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(ask).toHaveBeenCalledTimes(2);
    stop();
  });

  it("asks a service with no curve route again only after ten minutes", async () => {
    const ask = vi
      .fn()
      .mockRejectedValue(new MarketDataRequestError("not found", "https://sim/v1/curve", 404));
    const { onNotOffered, onAnswer, stop } = start(ask);
    await vi.advanceTimersByTimeAsync(10 * 60_000 - 1);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(onNotOffered).toHaveBeenCalledTimes(1);
    expect(onAnswer).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(ask).toHaveBeenCalledTimes(2);
    stop();
  });

  it("goes back to asking every five seconds once a missing route answers", async () => {
    const ask = vi
      .fn()
      .mockRejectedValueOnce(new MarketDataRequestError("not found", "https://sim/v1/curve", 404))
      .mockResolvedValue(ANSWER);
    const { onAnswer, stop } = start(ask);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(onAnswer).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(ask).toHaveBeenCalledTimes(3);
    stop();
  });

  it("backs off up to a minute while the service has no curve yet (503)", async () => {
    const ask = vi.fn().mockResolvedValue(null);
    const { stop } = start(ask);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(60_000 * 10);
    const calls = ask.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ask.mock.calls.length - calls).toBe(1);
    stop();
  });

  it("backs off after a failure and does not report it as an absent route", async () => {
    const ask = vi
      .fn()
      .mockRejectedValue(new MarketDataRequestError("down", "https://sim/v1/curve", 500));
    const { onNotOffered, stop } = start(ask);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(ask).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(onNotOffered).not.toHaveBeenCalled();
    stop();
  });

  it("asks no more once stopped", async () => {
    const ask = vi.fn().mockResolvedValue(ANSWER);
    const { stop } = start(ask);
    await vi.advanceTimersByTimeAsync(0);
    stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ask).toHaveBeenCalledTimes(1);
  });
});
