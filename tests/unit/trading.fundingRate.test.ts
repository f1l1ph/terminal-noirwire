import { describe, expect, it } from "vitest";
import { toFixedPoint } from "@/lib/trading/decimal";
import {
  FUNDING_CLOSED_NOTE,
  fundingBarText,
  fundingCountdown,
  fundingLineFor,
  fundingPayer,
  fundingRateLine,
  fundingRatePercent,
  positionFundingLine,
  ticketFundingText,
} from "@/lib/trading/fundingRate";

const fp = toFixedPoint;

describe("fundingRatePercent", () => {
  it("shows parts per million as a percent with four decimals", () => {
    expect(fundingRatePercent(100)).toBe("0.0100%");
    expect(fundingRatePercent(-250)).toBe("-0.0250%");
    expect(fundingRatePercent(0)).toBe("0.0000%");
    expect(fundingRatePercent(12_345)).toBe("1.2345%");
  });

  it("adds the period in the line", () => {
    expect(fundingRateLine(100)).toBe("0.0100% per hour");
  });
});

describe("fundingPayer", () => {
  it("names who pays", () => {
    expect(fundingPayer(100)).toBe("Longs pay shorts");
    expect(fundingPayer(-100)).toBe("Shorts pay longs");
    expect(fundingPayer(0)).toBe("Nobody pays");
  });
});

describe("fundingCountdown", () => {
  const now = 1_000_000;
  it("counts down in the largest sensible units", () => {
    expect(fundingCountdown(now + 45_000, now)).toBe("in 45 seconds");
    expect(fundingCountdown(now + 1_000, now)).toBe("in 1 second");
    expect(fundingCountdown(now + 12 * 60_000, now)).toBe("in 12 minutes");
    expect(fundingCountdown(now + 60_000, now)).toBe("in 1 minute");
    expect(fundingCountdown(now + 65 * 60_000, now)).toBe("in 1 hour 5 minutes");
    expect(fundingCountdown(now + 2 * 3_600_000, now)).toBe("in 2 hours");
  });

  it("rounds a part second up and says now once due", () => {
    expect(fundingCountdown(now + 400, now)).toBe("in 1 second");
    expect(fundingCountdown(now, now)).toBe("now");
    expect(fundingCountdown(now - 5_000, now)).toBe("now");
  });
});

describe("the rate the exchange states", () => {
  const state = { ratePerHourPpm: 125, nextStepAtMs: 1_000 + 12 * 60_000, sessionOpen: true };

  it("is shown as the last step's rate, never as the rate the next step charges", () => {
    const bar = fundingBarText(state, 1_000);
    expect(bar.value).toBe("Last 0.0125% per hour, next in 12 minutes");
    expect(bar.title).toMatch(/next step may charge a different rate/);
    expect(fundingLineFor(state, "10", "100", "nUSD")).toBe(
      "Longs pay shorts. At the last rate, you pay about 0.13 nUSD per hour",
    );
    expect(fundingLineFor({ ...state, ratePerHourPpm: 0 }, "10", "100", "nUSD")).toBe(
      "The last funding step charged nothing",
    );
  });

  it("gives the phone ticket one line with the rate, the countdown and who pays, and none while closed", () => {
    expect(ticketFundingText(state, 1_000)).toBe(
      "Funding: last 0.0125% per hour, next in 12 minutes. Longs pay shorts.",
    );
    expect(ticketFundingText({ ...state, ratePerHourPpm: -80 }, 1_000)).toBe(
      "Funding: last -0.0080% per hour, next in 12 minutes. Shorts pay longs.",
    );
    expect(ticketFundingText({ ...state, sessionOpen: false }, 1_000)).toBeNull();
  });
});

describe("positionFundingLine", () => {
  const base = { mark: fp("100"), quoteSymbol: "nUSD", sessionOpen: true };

  it("says a long pays when the rate is positive, rounded up to the cent", () => {
    // Notional 1000 at 100 ppm per hour is 0.1; make it 0.1001 to see rounding.
    expect(positionFundingLine({ ...base, ppm: 100, size: fp("10") })).toBe(
      "You pay about 0.10 nUSD per hour",
    );
    expect(positionFundingLine({ ...base, ppm: 101, size: fp("10") })).toBe(
      "You pay about 0.11 nUSD per hour",
    );
  });

  it("says a short receives when the rate is positive, rounded down", () => {
    expect(positionFundingLine({ ...base, ppm: 101, size: fp("-10") })).toBe(
      "You receive about 0.10 nUSD per hour",
    );
  });

  it("flips for a negative rate", () => {
    expect(positionFundingLine({ ...base, ppm: -100, size: fp("10") })).toBe(
      "You receive about 0.10 nUSD per hour",
    );
    expect(positionFundingLine({ ...base, ppm: -100, size: fp("-10") })).toBe(
      "You pay about 0.10 nUSD per hour",
    );
  });

  it("says less than a cent instead of zero", () => {
    expect(positionFundingLine({ ...base, ppm: 1, size: fp("-1") })).toBe(
      "You receive less than 0.01 nUSD per hour",
    );
    expect(positionFundingLine({ ...base, ppm: 1, size: fp("1") })).toBe(
      "You pay about 0.01 nUSD per hour",
    );
  });

  it("says nothing is due at a zero rate and pauses while closed", () => {
    expect(positionFundingLine({ ...base, ppm: 0, size: fp("10") })).toBe(
      "No funding is due right now",
    );
    expect(positionFundingLine({ ...base, ppm: 100, size: fp("10"), sessionOpen: false })).toBe(
      "Funding is paused while this market is closed",
    );
  });

  it("is null without a mark", () => {
    expect(positionFundingLine({ ...base, ppm: 100, size: fp("10"), mark: null })).toBeNull();
  });
});

describe("closed session wording", () => {
  it("says funding stops and only reducing orders are accepted", () => {
    expect(FUNDING_CLOSED_NOTE).toContain("Funding is paused");
    expect(FUNDING_CLOSED_NOTE).toContain("reduce a position");
  });
});
