import type { FundingTerms } from "./types";

/** The program states a market's funding cap over this period, whatever the market's own interval. */
export const FUNDING_PERIOD_SECONDS = 28_800;

/** A span of whole seconds in words: "minute", "8 hours", "45 seconds". */
export function spanWords(seconds: number): string {
  if (seconds % 3_600 === 0) return seconds === 3_600 ? "hour" : `${seconds / 3_600} hours`;
  if (seconds % 60 === 0) return seconds === 60 ? "minute" : `${seconds / 60} minutes`;
  return seconds === 1 ? "second" : `${seconds} seconds`;
}

/** The market bar's funding figure: how often it is settled. */
export function fundingScheduleText(terms: FundingTerms): string {
  return `Every ${spanWords(terms.intervalSeconds)}`;
}

/** The most funding can take from a position, as the market's details state it. */
export function fundingCapText(terms: FundingTerms): string {
  return `Funding at most ${terms.capBps / 100}% of a position's value per ${spanWords(FUNDING_PERIOD_SECONDS)}`;
}

/** What funding is and which side pays it, in two plain sentences; the first names the market's own schedule once it is known. */
export function fundingExplanation(terms: FundingTerms | undefined): [string, string] {
  return [
    terms
      ? `Funding is a small payment between long and short positions, made up to once every ${spanWords(terms.intervalSeconds)}.`
      : "Funding is a small payment between long and short positions while they are open.",
    "When trades run above the mark price, longs pay shorts, and when they run below it, shorts pay longs.",
  ];
}
