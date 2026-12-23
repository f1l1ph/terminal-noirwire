import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CloseWindow } from "@/lib/trading/closeHold";
import { closeWindowSentence } from "@/lib/trading/closeHoldCopy";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Friday 2026-12-18, 20:00 in New York. */
const FRIDAY_CLOSE = Date.UTC(2026, 11, 19, 1, 0);
/** Friday 2026-12-18, 12:00 in New York. */
const FRIDAY_NOON = Date.UTC(2026, 11, 18, 17, 0);
/** Thursday 2026-12-17, 21:00 in New York. */
const THURSDAY_NIGHT = Date.UTC(2026, 11, 18, 2, 0);
/** Sunday 2026-12-20, 20:00 in New York. */
const SUNDAY_OPEN = Date.UTC(2026, 11, 21, 1, 0);

let zoneBefore: string | undefined;
beforeEach(() => {
  zoneBefore = process.env.TZ;
});
afterEach(() => {
  if (zoneBefore === undefined) delete process.env.TZ;
  else process.env.TZ = zoneBefore;
});

function inZone(zone: string): void {
  process.env.TZ = zone;
}

const closing = (closesAtMs: number, reopensAtMs: number | null = SUNDAY_OPEN): CloseWindow => ({
  kind: "closing",
  closesAtMs,
  reopensAtMs,
});

describe("the closing sentence", () => {
  it("names the close and the reopening by weekday", () => {
    inZone("America/New_York");
    expect(closeWindowSentence(closing(FRIDAY_CLOSE), THURSDAY_NIGHT)).toBe(
      "This market closes Fri 8:00 PM and reopens Sun 8:00 PM. The price can jump when it reopens, and you cannot trade in between.",
    );
  });

  it("names a close later today by its time", () => {
    inZone("America/New_York");
    expect(closeWindowSentence(closing(FRIDAY_CLOSE), FRIDAY_NOON)).toBe(
      "This market closes at 8:00 PM and reopens Sun 8:00 PM. The price can jump when it reopens, and you cannot trade in between.",
    );
  });

  it("says the reopening is later when the session does not give it", () => {
    inZone("America/New_York");
    expect(closeWindowSentence(closing(FRIDAY_CLOSE, null), FRIDAY_NOON)).toBe(
      "This market closes at 8:00 PM and reopens later. The price can jump when it reopens, and you cannot trade in between.",
    );
  });
});

describe("the closed sentence", () => {
  it("names the reopening of a closed market, or says later when the session gives none", () => {
    inZone("America/New_York");
    expect(
      closeWindowSentence({ kind: "closed", reopensAtMs: SUNDAY_OPEN }, FRIDAY_CLOSE + HOUR),
    ).toBe("This market is closed and reopens Sun 8:00 PM. The price can jump when it reopens.");
    expect(closeWindowSentence({ kind: "closed", reopensAtMs: null }, FRIDAY_CLOSE + HOUR)).toBe(
      "This market is closed and reopens later. The price can jump when it reopens.",
    );
  });

  it("is one plain line for a short break", () => {
    inZone("America/New_York");
    const reopens = Date.UTC(2026, 11, 17, 23, 0);
    expect(
      closeWindowSentence({ kind: "reopeningSoon", reopensAtMs: reopens }, reopens - 20 * MINUTE),
    ).toBe("This market reopens at 6:00 PM.");
  });
});

describe("the trader's own day and time", () => {
  it("in Europe, a Friday 20:00 New York close is early on Saturday, and the reopening Monday", () => {
    inZone("Europe/Bratislava");
    expect(closeWindowSentence(closing(FRIDAY_CLOSE), FRIDAY_NOON)).toContain(
      "closes Sat 2:00 AM and reopens Mon 2:00 AM",
    );
  });

  it("on the US Pacific coast, the same close is today at 5:00 PM and the reopening Sunday", () => {
    inZone("America/Los_Angeles");
    expect(closeWindowSentence(closing(FRIDAY_CLOSE), FRIDAY_NOON)).toContain(
      "closes at 5:00 PM and reopens Sun 5:00 PM",
    );
  });

  it("in the week Europe has changed its clocks and New York has not, the close is an hour nearer in Europe", () => {
    const close = Date.UTC(2026, 9, 31, 0, 0);
    const now = close - 6 * HOUR;
    inZone("Europe/Bratislava");
    expect(closeWindowSentence(closing(close, null), now)).toContain("closes Sat 1:00 AM");
    inZone("America/Los_Angeles");
    expect(closeWindowSentence(closing(close, null), now)).toContain("closes at 5:00 PM");
  });

  it("the week after New York changes, the gap is back to the usual hours", () => {
    const close = Date.UTC(2026, 10, 7, 1, 0);
    const now = close - 6 * HOUR;
    inZone("Europe/Bratislava");
    expect(closeWindowSentence(closing(close, null), now)).toContain("closes Sat 2:00 AM");
    inZone("America/Los_Angeles");
    expect(closeWindowSentence(closing(close, null), now)).toContain("closes at 5:00 PM");
  });
});
