import {
  abs,
  ceilDiv,
  ceilToTick,
  FIXED_POINT_SCALE,
  floorToTick,
  fromFixedPoint,
  parseFixed,
} from "./decimal";
import type { MarketFundingState } from "./marginAdapter";

const PPM = 1_000_000n;
const CENT = FIXED_POINT_SCALE / 100n;

export const FUNDING_CLOSED_NOTE =
  "This market is closed. Funding is paused, and only orders that reduce a position are accepted.";

/** A rate in parts per million as a percent: 100 is "0.0100%". */
export function fundingRatePercent(ppm: number): string {
  const magnitude = Math.abs(Math.round(ppm));
  const whole = Math.floor(magnitude / 10_000);
  const fraction = String(magnitude % 10_000).padStart(4, "0");
  return `${ppm < 0 && magnitude > 0 ? "-" : ""}${whole}.${fraction}%`;
}

export function fundingRateLine(ppm: number): string {
  return `${fundingRatePercent(ppm)} per hour`;
}

/** Which side pays at this rate. */
export function fundingPayer(ppm: number): string {
  if (ppm > 0) return "Longs pay shorts";
  if (ppm < 0) return "Shorts pay longs";
  return "Nobody pays";
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** Time to the next funding step in words; a part second counts as a whole one. */
export function fundingCountdown(nextStepAtMs: number, now: number): string {
  const seconds = Math.ceil((nextStepAtMs - now) / 1_000);
  if (seconds <= 0) return "now";
  if (seconds < 60) return `in ${plural(seconds, "second")}`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `in ${plural(minutes, "minute")}`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0
    ? `in ${plural(hours, "hour")}`
    : `in ${plural(hours, "hour")} ${plural(rest, "minute")}`;
}

/**
 * What funding costs or pays a position each hour, in a sentence, rounded
 * against the trader: a cost up, a payment down. `size` is the signed size
 * and `mark` the price, both fixed-point.
 */
export function positionFundingLine(params: {
  ppm: number;
  size: bigint;
  mark: bigint | null;
  quoteSymbol: string;
  sessionOpen: boolean;
}): string | null {
  const { ppm, size, mark, quoteSymbol, sessionOpen } = params;
  if (!sessionOpen) return "Funding is paused while this market is closed";
  if (mark === null) return null;
  if (ppm === 0 || size === 0n) return "No funding is due right now";
  const pays = ppm > 0 === size > 0n;
  const numerator = abs(size) * mark * BigInt(Math.abs(ppm));
  const denominator = FIXED_POINT_SCALE * PPM;
  if (pays) {
    const cost = ceilToTick(ceilDiv(numerator, denominator), CENT);
    return `You pay about ${fromFixedPoint(cost, 2)} ${quoteSymbol} per hour`;
  }
  const received = floorToTick(numerator / denominator, CENT);
  return received === 0n
    ? `You receive less than 0.01 ${quoteSymbol} per hour`
    : `You receive about ${fromFixedPoint(received, 2)} ${quoteSymbol} per hour`;
}

const NEXT_RATE_MAY_DIFFER = "The next step may charge a different rate.";

/** The last step's rate and when the next step comes, as the header and the phone ticket both word it after "last". */
const rateAndNextStep = (state: MarketFundingState, now: number) =>
  `${fundingRateLine(state.ratePerHourPpm)}, next ${fundingCountdown(state.nextStepAtMs, now)}`;

/** The market header's funding figure: the last step's rate and when the next step comes, or that funding is paused. */
export function fundingBarText(
  state: MarketFundingState,
  now: number,
): { value: string; title: string; note: string } {
  if (!state.sessionOpen) {
    return { value: "Paused, market closed", title: FUNDING_CLOSED_NOTE, note: "" };
  }
  return {
    value: `Last ${rateAndNextStep(state, now)}`,
    title: `${fundingPayer(state.ratePerHourPpm)} at the last step's rate. ${NEXT_RATE_MAY_DIFFER}`,
    note: fundingPayer(state.ratePerHourPpm),
  };
}

/** The phone ticket's funding line, which stands in for the header a phone does not show; null while the market is closed. */
export function ticketFundingText(state: MarketFundingState, now: number): string | null {
  if (!state.sessionOpen) return null;
  return `Funding: last ${rateAndNextStep(state, now)}. ${fundingPayer(state.ratePerHourPpm)}.`;
}

/**
 * A position's funding line from the market's funding state and the
 * position's signed size as typed; null while the size or mark cannot be
 * read. The state holds the rate the last step charged, so the line says so.
 */
export function fundingLineFor(
  state: MarketFundingState,
  size: string,
  mark: string | null,
  quoteSymbol: string,
): string | null {
  const parsedSize = parseFixed(size);
  if (parsedSize === null) return null;
  const cost = positionFundingLine({
    ppm: state.ratePerHourPpm,
    size: parsedSize,
    mark: mark === null ? null : parseFixed(mark),
    quoteSymbol,
    sessionOpen: state.sessionOpen,
  });
  if (cost === null || !state.sessionOpen || parsedSize === 0n) return cost;
  if (state.ratePerHourPpm === 0) return "The last funding step charged nothing";
  const lead = `${fundingPayer(state.ratePerHourPpm)}. At the last rate,`;
  return `${lead} ${cost.charAt(0).toLowerCase()}${cost.slice(1)}`;
}
