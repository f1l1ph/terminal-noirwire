import { opensAtText } from "@/lib/market-data/session";
import type { CloseWindow } from "./closeHold";

/** A close or reopening as a sentence names it, in the trader's own time zone: "at 8:00 PM" today, "Sun 8:00 PM" within the week, "Jan 4 8:00 PM" beyond. */
function whenText(atMs: number, now: number): string {
  const text = opensAtText(atMs, now);
  return new Date(atMs).toDateString() === new Date(now).toDateString() ? `at ${text}` : text;
}

function reopensText(reopensAtMs: number | null, now: number): string {
  return reopensAtMs === null ? "later" : whenText(reopensAtMs, now);
}

/** The block's sentence: when the market closes or reopens, and that the price can jump in between; one plain line for a short break. */
export function closeWindowSentence(window: CloseWindow, now: number): string {
  switch (window.kind) {
    case "closing":
      return `This market closes ${whenText(window.closesAtMs, now)} and reopens ${reopensText(window.reopensAtMs, now)}. The price can jump when it reopens, and you cannot trade in between.`;
    case "closed":
      return `This market is closed and reopens ${reopensText(window.reopensAtMs, now)}. The price can jump when it reopens.`;
    case "reopeningSoon":
      return `This market reopens ${whenText(window.reopensAtMs, now)}.`;
  }
}
