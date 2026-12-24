"use client";

import { EarningsAhead, TicketEarningsNote } from "@/components/EarningsAhead";
import { HoldingThroughClose } from "@/components/HoldingThroughClose";
import { PositionLiquidationHelp, RoomLine } from "@/components/LiquidationHelp";
import { TicketLiquidationLine } from "@/components/TicketLiquidationLine";
import { panel, sectionLabel } from "@/components/ui/styles";
import type { MarketEarnings } from "@/lib/market-data/earnings";
import type { CloseWindow } from "@/lib/trading/closeHold";
import { earningsAhead, type EarningsAhead as Ahead } from "@/lib/trading/earningsAhead";
import type { LiquidationMove, LiquidationRoom } from "@/lib/trading/liquidationRoom";
import type { SafeCut } from "@/lib/trading/positionRisk";

/** Thursday 2026-12-17, 12:00 in New York. */
const NOW = Date.UTC(2026, 11, 17, 17, 0);
const HOUR = 3_600_000;
const FRIDAY_CLOSE = Date.UTC(2026, 11, 19, 1, 0);
const SUNDAY_OPEN = Date.UTC(2026, 11, 21, 1, 0);

const noop = () => {};

const MOVES: { label: string; move: LiquidationMove; level: "normal" | "warning" | "danger" }[] = [
  { label: "Plenty of room", move: { kind: "move", bps: 1840n }, level: "normal" },
  { label: "Account getting close", move: { kind: "move", bps: 320n }, level: "warning" },
  { label: "Reached", move: { kind: "reached" }, level: "danger" },
  { label: "No price liquidates it", move: { kind: "none" }, level: "normal" },
];

const CUTS: { label: string; cut: SafeCut }[] = [
  { label: "A cut survives the move", cut: { kind: "cut", size: "0.75" } },
  { label: "Already survives", cut: { kind: "survives" } },
  { label: "Cannot survive", cut: { kind: "cannot" } },
];

const room = (
  level: "normal" | "warning" | "danger",
  roomAtoms: bigint,
  belowMaintenance = false,
): LiquidationRoom => ({
  kind: "known",
  roomAtoms,
  penaltyAtoms: 12_500_000n,
  maintenanceAtoms: 80_000_000n,
  belowMaintenance,
  level,
});

const ROOMS: { label: string; room: LiquidationRoom }[] = [
  { label: "Room, normal", room: room("normal", 420_000_000n) },
  { label: "Room, short", room: room("warning", 18_000_000n) },
  { label: "Room, none", room: room("danger", 0n) },
  { label: "Room, liquidatable now", room: room("danger", 0n, true) },
  { label: "Room, unknown", room: { kind: "unknown" } },
];

const earnings = (nextDate: string, confirmed: boolean, moves: string[]): MarketEarnings => ({
  ticker: "NVDA",
  updated: "2026-12-01",
  releases: moves.map((movePercent, index) => ({
    date: `2026-0${index + 6}-20`,
    timing: "after-close" as const,
    movePercent,
    sources: ["https://www.sec.gov/example"],
  })),
  next: { date: nextDate, timing: "after-close", confirmed, source: null },
});

const OPEN_ALL_WEEK = {
  open: true,
  nextChangeAtMs: FRIDAY_CLOSE,
  followingChangeAtMs: SUNDAY_OPEN,
};
const CLOSED_AT_RELEASE = {
  open: true,
  nextChangeAtMs: Date.UTC(2026, 11, 17, 20, 0),
  followingChangeAtMs: Date.UTC(2026, 11, 18, 14, 0),
};

function aheadOf(params: {
  earnings: MarketEarnings;
  session: typeof OPEN_ALL_WEEK;
  move: LiquidationMove;
}): Ahead {
  const result = earningsAhead({
    market: { session: params.session },
    earnings: params.earnings,
    move: params.move,
    now: NOW,
  });
  if (!result) throw new Error("The fixture earnings are out of range.");
  return result;
}

const EARNINGS_STATES: { label: string; ahead: Ahead }[] = [
  {
    label: "Open at release, safe",
    ahead: aheadOf({
      earnings: earnings("2026-12-17", true, ["-6.50", "3.00"]),
      session: OPEN_ALL_WEEK,
      move: { kind: "move", bps: 2000n },
    }),
  },
  {
    label: "Closed at release, would liquidate",
    ahead: aheadOf({
      earnings: earnings("2026-12-17", false, ["-9.50", "3.00"]),
      session: CLOSED_AT_RELEASE,
      move: { kind: "move", bps: 500n },
    }),
  },
  {
    label: "No past moves listed",
    ahead: aheadOf({
      earnings: earnings("2026-12-19", true, []),
      session: OPEN_ALL_WEEK,
      move: { kind: "none" },
    }),
  },
];

const CLOSURES: { label: string; closure: CloseWindow; now: number }[] = [
  {
    label: "Stock market closing for the weekend",
    closure: { kind: "closing", closesAtMs: FRIDAY_CLOSE, reopensAtMs: SUNDAY_OPEN },
    now: FRIDAY_CLOSE - 5 * HOUR,
  },
  {
    label: "Closing, reopening not given",
    closure: { kind: "closing", closesAtMs: FRIDAY_CLOSE, reopensAtMs: null },
    now: FRIDAY_CLOSE - 5 * HOUR,
  },
  {
    label: "Closed, long",
    closure: { kind: "closed", reopensAtMs: SUNDAY_OPEN },
    now: FRIDAY_CLOSE + HOUR,
  },
  {
    label: "Metal, daily break ending soon",
    closure: { kind: "reopeningSoon", reopensAtMs: NOW + 20 * 60_000 },
    now: NOW,
  },
];

const WIDTHS = ["w-full max-w-[420px]"];

function Frame({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className={`${panel} ${WIDTHS[0]} flex flex-col gap-2 p-3`}>
      <p className={sectionLabel}>{label}</p>
      {children}
    </div>
  );
}

/** A development-only page showing the liquidation help, the earnings notice and the closing-bell notice in their main states, so they can be looked at without a live exchange. */
export function NoticesFixture() {
  return (
    <main className="flex flex-col gap-8 p-4">
      <section className="flex flex-col gap-3" aria-label="Liquidation help">
        <h2 className="text-ink-strong text-[16px] font-medium">Liquidation help</h2>
        <div className="flex flex-wrap items-start gap-3">
          <Frame label="Ticket estimate, price">
            <TicketLiquidationLine
              liquidation={{ kind: "price", price: "112.40" }}
              decimals={2}
              quoteUnit="USDC"
            />
          </Frame>
          <Frame label="Ticket estimate, other positions">
            <TicketLiquidationLine
              liquidation={{ kind: "otherPositions" }}
              decimals={2}
              quoteUnit="USDC"
            />
          </Frame>
          <Frame label="Ticket estimate, none">
            <TicketLiquidationLine liquidation={{ kind: "none" }} decimals={2} quoteUnit="USDC" />
          </Frame>
          {ROOMS.map((item) => (
            <Frame key={item.label} label={item.label}>
              <RoomLine room={item.room} quoteSymbol="USDC" withNote />
            </Frame>
          ))}
          {MOVES.map((item) =>
            CUTS.slice(0, item.label === "Plenty of room" ? 3 : 1).map((cut) => (
              <Frame key={`${item.label}-${cut.label}`} label={`${item.label}, ${cut.label}`}>
                <PositionLiquidationHelp
                  move={item.move}
                  level={item.level}
                  safeCutFor={() => cut.cut}
                  onReduceBy={noop}
                />
              </Frame>
            )),
          )}
        </div>
      </section>

      <section className="flex flex-col gap-3" aria-label="Earnings notice">
        <h2 className="text-ink-strong text-[16px] font-medium">Earnings notice</h2>
        <div className="flex flex-wrap items-start gap-3">
          {EARNINGS_STATES.map((item) => (
            <Frame key={item.label} label={`Position, ${item.label}`}>
              <EarningsAhead
                ahead={item.ahead}
                marketName="NVIDIA"
                tradable
                safeCutFor={() => ({ kind: "cut", size: "0.5" })}
                onReduceBy={noop}
              />
            </Frame>
          ))}
          {EARNINGS_STATES.map((item) => (
            <Frame key={`ticket-${item.label}`} label={`Ticket, ${item.label}`}>
              <TicketEarningsNote ahead={item.ahead} marketName="NVIDIA" />
            </Frame>
          ))}
        </div>
      </section>

      <section className="flex flex-col gap-3" aria-label="Closing bell notice">
        <h2 className="text-ink-strong text-[16px] font-medium">Closing bell notice</h2>
        <div className="flex flex-wrap items-start gap-3">
          {CLOSURES.map((item) => (
            <Frame key={item.label} label={item.label}>
              <HoldingThroughClose closure={item.closure} now={item.now} />
            </Frame>
          ))}
        </div>
      </section>
    </main>
  );
}
