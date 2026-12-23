import { describe, expect, it } from "vitest";

import { ceilDiv, toFixedPoint } from "@/lib/trading/decimal";
import { estimateLiquidation, type RiskPosition } from "@/lib/trading/liquidation";
import {
  moveToLiquidation,
  roomBeforeLiquidation,
  safeSize,
  type RoomPosition,
} from "@/lib/trading/liquidationRoom";

const fp = toFixedPoint;
const USDC = 1_000_000n;
const AS = 1_000_000_000_000n;
const BPS = 10_000n;

const abs = (value: bigint): bigint => (value < 0n ? -value : value);

/** Long 10 SOL at a mark of 150 with a 5% maintenance margin, bought for `paid` nUSD. */
function solLong(paid: bigint): RiskPosition {
  return { size: fp("10"), quoteAtoms: -paid * USDC, mark: fp("150"), maintenanceBps: 500 };
}

const COSTS = { takerFeeBps: 5, liqPenaltyBps: 200, sizeStep: fp("0.001") };
const FREE = { takerFeeBps: 0, liqPenaltyBps: 0, sizeStep: fp("0.001") };

interface Change {
  index: number;
  /** The changed position's mark, times `den`. */
  markNum: bigint;
  den: bigint;
  cut?: bigint;
  feeBps?: number;
}

/**
 * Equity less maintenance margin, scaled up (only its sign is read), added up
 * position by position as the engine's margin module does it. `change` cuts
 * one position at its current mark, paying the taker fee rounded up to an
 * atom, and then prices it at another mark.
 */
function aboveLine(collateral: bigint, positions: RiskPosition[], change?: Change): bigint {
  const den = change?.den ?? 1n;
  let equity = collateral * AS * den;
  let required = 0n;
  positions.forEach((position, at) => {
    let size = position.size;
    let mark = position.mark! * den;
    let quote = position.quoteAtoms * AS * den;
    if (change && at === change.index) {
      const side = position.size > 0n ? 1n : -1n;
      const cut = change.cut ?? 0n;
      size = position.size - side * cut;
      quote += side * cut * position.mark! * den;
      const fee =
        cut === 0n ? 0n : ceilDiv(cut * position.mark! * BigInt(change.feeBps ?? 0), AS * BPS);
      equity -= fee * AS * den;
      mark = change.markNum;
    }
    equity += size * mark + quote;
    required += abs(size) * mark * BigInt(position.maintenanceBps);
  });
  return equity * BPS - required;
}

/** `aboveLine` after `positions[index]`'s mark moves `bps` against it, having first been cut by `cut`. */
function afterMove(
  collateral: bigint,
  positions: RiskPosition[],
  index: number,
  bps: bigint,
  cut = 0n,
  feeBps = 0,
): bigint {
  const own = positions[index]!;
  const side = own.size > 0n ? 1n : -1n;
  return aboveLine(collateral, positions, {
    index,
    markNum: own.mark! * (BPS - side * bps),
    den: BPS,
    cut,
    feeBps,
  });
}

function withCosts(positions: RiskPosition[], costs = COSTS): RoomPosition[] {
  return positions.map((position) => ({ ...position, ...costs }));
}

function expectMoveIsTheEdge(collateral: bigint, positions: RiskPosition[], index: number) {
  const move = moveToLiquidation(collateral, positions, index);
  if (move.kind !== "move") throw new Error(`expected a move, got ${move.kind}`);
  expect(afterMove(collateral, positions, index, move.bps)).toBeGreaterThanOrEqual(0n);
  expect(afterMove(collateral, positions, index, move.bps + 1n)).toBeLessThanOrEqual(0n);
  return move.bps;
}

function expectSafeIsTheEdge(
  collateral: bigint,
  positions: RiskPosition[],
  index: number,
  moveBps: bigint,
  takerFeeBps: number,
  lot: bigint,
) {
  const safe = safeSize(collateral, positions, index, { moveBps, takerFeeBps, lot });
  if (safe.kind !== "cut") throw new Error(`expected a cut, got ${safe.kind}`);
  const held = abs(positions[index]!.size);
  expect(safe.keep + safe.cut).toBe(held);
  expect(safe.cut === held || safe.cut % lot === 0n).toBe(true);
  expect(afterMove(collateral, positions, index, moveBps, safe.cut, takerFeeBps)).toBeGreaterThan(
    0n,
  );
  if (safe.cut >= lot) {
    expect(
      afterMove(collateral, positions, index, moveBps, safe.cut - lot, takerFeeBps),
    ).toBeLessThanOrEqual(0n);
  }
  return safe;
}

describe("roomBeforeLiquidation", () => {
  it("is equity less maintenance margin and the closing fee, with the most a liquidation could take kept apart, for a long", () => {
    const room = roomBeforeLiquidation(500n * USDC, withCosts([solLong(1000n)]));
    // Equity 1000, maintenance 75, fee 0.75; penalty 30 plus one atom per 0.001 SOL step.
    expect(room).toEqual({
      kind: "known",
      roomAtoms: 924_250_000n,
      penaltyAtoms: 30_010_000n,
      maintenanceAtoms: 75_000_000n,
      belowMaintenance: false,
      level: "normal",
    });
  });

  it("is the same for the mirror short", () => {
    const short: RiskPosition = { ...solLong(0n), size: fp("-10"), quoteAtoms: 2000n * USDC };
    const room = roomBeforeLiquidation(500n * USDC, withCosts([short]));
    expect(room).toMatchObject({ kind: "known", roomAtoms: 924_250_000n });
  });

  it("never counts a penalty larger than the account's equity, and none once equity is gone", () => {
    expect(roomBeforeLiquidation(20n * USDC, withCosts([solLong(1500n)]))).toMatchObject({
      roomAtoms: 0n,
      penaltyAtoms: 20_000_000n,
    });
    expect(roomBeforeLiquidation(1n * USDC, withCosts([solLong(1500n)]))).toMatchObject({
      penaltyAtoms: 1_000_000n,
    });
    expect(roomBeforeLiquidation(0n, withCosts([solLong(1501n)]))).toMatchObject({
      penaltyAtoms: 0n,
    });
  });

  it("sums every position's margin and costs under one collateral", () => {
    const ethShort: RiskPosition = {
      size: fp("-0.5"),
      quoteAtoms: 1600n * USDC,
      mark: fp("3000"),
      maintenanceBps: 500,
    };
    const room = roomBeforeLiquidation(400n * USDC, withCosts([solLong(1500n), ethShort]));
    // Equity 500, maintenance 150, closing fees 0.75 each; penalties 30.01 and 30.0005.
    expect(room).toMatchObject({
      kind: "known",
      roomAtoms: 348_500_000n,
      penaltyAtoms: 60_010_500n,
      maintenanceAtoms: 150_000_000n,
    });
  });

  it("is zero and says so at exactly the maintenance line, one atom above and one atom below", () => {
    const at = { ...solLong(1925n) };
    expect(roomBeforeLiquidation(500n * USDC, withCosts([at], FREE))).toMatchObject({
      roomAtoms: 0n,
      belowMaintenance: false,
      level: "danger",
    });
    const above = { ...at, quoteAtoms: at.quoteAtoms + 1n };
    expect(roomBeforeLiquidation(500n * USDC, withCosts([above], FREE))).toMatchObject({
      roomAtoms: 1n,
      belowMaintenance: false,
    });
    const below = { ...at, quoteAtoms: at.quoteAtoms - 1n };
    expect(roomBeforeLiquidation(500n * USDC, withCosts([below], FREE))).toMatchObject({
      roomAtoms: 0n,
      belowMaintenance: true,
    });
  });

  it("warns under 20% of maintenance margin and turns to danger under 5%", () => {
    const levelAt = (roomAtoms: bigint) => {
      const position = { ...solLong(1925n), quoteAtoms: -1925n * USDC + roomAtoms };
      const room = roomBeforeLiquidation(500n * USDC, withCosts([position], FREE));
      return room.kind === "known" ? room.level : null;
    };
    expect(levelAt(15_000_000n)).toBe("normal");
    expect(levelAt(14_999_999n)).toBe("warning");
    expect(levelAt(3_750_000n)).toBe("warning");
    expect(levelAt(3_749_999n)).toBe("danger");
  });

  it("is the whole collateral at zero leverage, and the margin and closing fee leave half of it at maximum leverage", () => {
    expect(roomBeforeLiquidation(1000n * USDC, [])).toMatchObject({
      roomAtoms: 1000n * USDC,
      maintenanceAtoms: 0n,
      level: "normal",
    });
    // 10x on a 10% initial margin: equity 150 of 1500.
    expect(roomBeforeLiquidation(150n * USDC, withCosts([solLong(1500n)]))).toMatchObject({
      roomAtoms: 74_250_000n,
      level: "normal",
    });
  });

  it("is unknown while any open position has no fresh mark", () => {
    const stale = { ...solLong(1000n), mark: null };
    expect(roomBeforeLiquidation(500n * USDC, withCosts([stale]))).toEqual({ kind: "unknown" });
  });
});

describe("moveToLiquidation", () => {
  it("is the whole basis points a long can fall without reaching the line, never more than the exact move", () => {
    const positions = [solLong(1000n)];
    expect(expectMoveIsTheEdge(500n * USDC, positions, 0)).toBe(6491n);
  });

  it("is the whole basis points a short can rise without reaching the line, never more than the exact move", () => {
    const short: RiskPosition = { ...solLong(0n), size: fp("-10"), quoteAtoms: 2000n * USDC };
    expect(expectMoveIsTheEdge(500n * USDC, [short], 0)).toBe(5873n);
  });

  it("agrees with the liquidation price of a seat with one position, to the basis point", () => {
    const short: RiskPosition = { ...solLong(0n), size: fp("-10"), quoteAtoms: 2000n * USDC };
    for (const position of [solLong(1000n), solLong(1500n), short]) {
      const move = moveToLiquidation(500n * USDC, [position], 0);
      const price = estimateLiquidation(500n * USDC, [position], 0);
      if (move.kind !== "move" || price.kind !== "price") throw new Error("expected both");
      const mark = position.mark!;
      const distance = abs(mark - price.price) * BPS;
      expect(distance).toBeLessThan((move.bps + 1n) * mark);
      expect(distance).toBeGreaterThan(move.bps * mark - BPS);
    }
  });

  it("counts a position in another market that hedges this one, held at its mark", () => {
    const ethShort: RiskPosition = {
      size: fp("-0.5"),
      quoteAtoms: 1600n * USDC,
      mark: fp("3000"),
      maintenanceBps: 500,
    };
    const positions = [solLong(1500n), ethShort];
    // The short's profit of 100 carries SOL further than its own margin of 75 costs.
    expect(expectMoveIsTheEdge(100n * USDC, positions, 0)).toBe(350n);
    expectMoveIsTheEdge(100n * USDC, positions, 1);
    expect(moveToLiquidation(100n * USDC, [solLong(1500n)], 0)).toEqual({
      kind: "move",
      bps: 175n,
    });
  });

  it("is reached at exactly the line, under one basis point one atom above it, and reached one atom below", () => {
    const at = solLong(1925n);
    expect(moveToLiquidation(500n * USDC, [at], 0)).toEqual({ kind: "reached" });
    const above = { ...at, quoteAtoms: at.quoteAtoms + 1n };
    expect(moveToLiquidation(500n * USDC, [above], 0)).toEqual({ kind: "move", bps: 0n });
    const below = { ...at, quoteAtoms: at.quoteAtoms - 1n };
    expect(moveToLiquidation(500n * USDC, [below], 0)).toEqual({ kind: "reached" });
  });

  it("has none for a long the collateral covers in full, and a long's line at maximum leverage", () => {
    expect(moveToLiquidation(1500n * USDC, [solLong(1500n)], 0)).toEqual({ kind: "none" });
    expect(expectMoveIsTheEdge(150n * USDC, [solLong(1500n)], 0)).toBe(526n);
  });

  it("is unknown without this market's mark or another open position's", () => {
    expect(moveToLiquidation(500n * USDC, [{ ...solLong(1000n), mark: null }], 0)).toEqual({
      kind: "unknown",
    });
    const staleOther = { ...solLong(0n), mark: null };
    expect(moveToLiquidation(500n * USDC, [solLong(1000n), staleOther], 0)).toEqual({
      kind: "unknown",
    });
  });
});

describe("safeSize", () => {
  const lot = fp("0.001");

  it("cuts a long to the largest size that survives, in whole lots, with the fee for the cut", () => {
    const safe = expectSafeIsTheEdge(116n * USDC, [solLong(1500n)], 0, 1000n, 5, lot);
    expect(safe.keep % lot).toBe(0n);
    const free = safeSize(116n * USDC, [solLong(1500n)], 0, {
      moveBps: 1000n,
      takerFeeBps: 0,
      lot,
    });
    if (free.kind !== "cut") throw new Error("expected a cut");
    expect(free.keep).toBeGreaterThan(safe.keep);
  });

  it("cuts a short the same way", () => {
    const short: RiskPosition = { ...solLong(0n), size: fp("-10"), quoteAtoms: 1500n * USDC };
    expectSafeIsTheEdge(116n * USDC, [short], 0, 2000n, 5, lot);
  });

  it("rounds to a coarser lot, and keeps the cut whole when the position is not", () => {
    expectSafeIsTheEdge(116n * USDC, [solLong(1500n)], 0, 1000n, 5, fp("0.01"));
    const odd = { ...solLong(1500n), size: fp("10.005") };
    const safe = expectSafeIsTheEdge(116n * USDC, [odd], 0, 1000n, 5, fp("0.01"));
    expect(safe.cut % fp("0.01")).toBe(0n);
  });

  it("says the position already survives when it does, and cannot when even closing it does not", () => {
    expect(
      safeSize(1500n * USDC, [solLong(1500n)], 0, { moveBps: 2000n, takerFeeBps: 5, lot }),
    ).toEqual({ kind: "survives" });
    const underwater: RiskPosition = {
      size: fp("1"),
      quoteAtoms: -4000n * USDC,
      mark: fp("3000"),
      maintenanceBps: 500,
    };
    const small = { ...solLong(0n), size: fp("1"), quoteAtoms: -150n * USDC };
    expect(
      safeSize(500n * USDC, [small, underwater], 0, { moveBps: 500n, takerFeeBps: 5, lot }),
    ).toEqual({ kind: "cannot" });
  });

  it("cuts a position held at maximum leverage to well under half against a 20% move", () => {
    const safe = expectSafeIsTheEdge(150n * USDC, [solLong(1500n)], 0, 2000n, 5, lot);
    expect(safe.keep).toBeLessThan(fp("5"));
    expect(safe.keep).toBeGreaterThan(0n);
  });

  it("is unknown for a long's move of 100% or more, or no lot", () => {
    expect(
      safeSize(116n * USDC, [solLong(1500n)], 0, { moveBps: 10_000n, takerFeeBps: 5, lot }),
    ).toEqual({ kind: "unknown" });
    expect(
      safeSize(116n * USDC, [solLong(1500n)], 0, { moveBps: 1000n, takerFeeBps: 5, lot: 0n }),
    ).toEqual({ kind: "unknown" });
  });
});

describe("at a market's own decimals", () => {
  for (const { decimals, mark, size } of [
    { decimals: 2, mark: "150.25", size: "12.34" },
    { decimals: 3, mark: "3200.125", size: "1.234" },
    { decimals: 5, mark: "0.61234", size: "9876.54321" },
    { decimals: 8, mark: "0.00012345", size: "123456.78901234" },
  ]) {
    it(`finds the edge of the move and of the safe size at ${decimals} decimals`, () => {
      const lot = 10n ** BigInt(9 - decimals);
      const position: RiskPosition = {
        size: fp(size),
        quoteAtoms: -(fp(size) * fp(mark)) / AS,
        mark: fp(mark),
        maintenanceBps: 500,
      };
      const notional = (fp(size) * fp(mark)) / AS;
      const collateral = notional / 8n;
      expectMoveIsTheEdge(collateral, [position], 0);
      expectSafeIsTheEdge(collateral, [position], 0, 2000n, 5, lot);
      const short = { ...position, size: -position.size, quoteAtoms: -position.quoteAtoms };
      expectMoveIsTheEdge(collateral, [short], 0);
      expectSafeIsTheEdge(collateral, [short], 0, 2000n, 5, lot);
    });
  }
});

/** A small seeded generator (mulberry32), so a failure reproduces. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function between(random: () => number, low: bigint, high: bigint): bigint {
  return low + BigInt(Math.floor(random() * Number(high - low + 1n)));
}

describe("over 200 seeded random accounts", () => {
  it("rounds every figure against the trader", () => {
    const random = seeded(20_261_223);
    let moves = 0;
    let cuts = 0;
    for (let account = 0; account < 200; account += 1) {
      const count = Number(between(random, 1n, 3n));
      const positions: RoomPosition[] = [];
      const lots: bigint[] = [];
      let notional = 0n;
      for (let market = 0; market < count; market += 1) {
        const decimals = [2, 3, 5, 8][Number(between(random, 0n, 3n))]!;
        const lot = 10n ** BigInt(9 - decimals);
        const mark = between(random, 500_000_000n, 70_000_000_000_000n);
        const entry = (mark * between(random, 9_500n, 10_500n)) / BPS;
        const side = random() < 0.5 ? 1n : -1n;
        const size = side * between(random, 1n, 200_000n) * lot;
        positions.push({
          size,
          quoteAtoms: -(size * entry) / AS,
          mark,
          maintenanceBps: Number(between(random, 100n, 2_000n)),
          takerFeeBps: Number(between(random, 0n, 20n)),
          liqPenaltyBps: Number(between(random, 0n, 300n)),
          sizeStep: lot,
        });
        lots.push(lot);
        notional += (abs(size) * mark) / AS;
      }
      const collateral = (notional * between(random, 300n, 8_000n)) / BPS;

      const room = roomBeforeLiquidation(collateral, positions);
      if (room.kind !== "known") throw new Error("expected a known room");
      expect(room.roomAtoms).toBeGreaterThanOrEqual(0n);
      if (room.roomAtoms > 0n) {
        expect(room.roomAtoms * AS * BPS).toBeLessThanOrEqual(aboveLine(collateral, positions));
      }

      const move = moveToLiquidation(collateral, positions, 0);
      if (move.kind === "move") {
        moves += 1;
        expectMoveIsTheEdge(collateral, positions, 0);
      } else if (move.kind === "reached") {
        expect(aboveLine(collateral, positions)).toBeLessThanOrEqual(0n);
      } else {
        expect(move.kind).toBe("none");
        expect(positions[0]!.size).toBeGreaterThan(0n);
        expect(afterMove(collateral, positions, 0, BPS - 1n)).toBeGreaterThan(0n);
      }

      for (const moveBps of [500n, 1000n, 2000n]) {
        const fee = positions[0]!.takerFeeBps;
        const safe = safeSize(collateral, positions, 0, {
          moveBps,
          takerFeeBps: fee,
          lot: lots[0]!,
        });
        if (safe.kind === "cut") {
          cuts += 1;
          expectSafeIsTheEdge(collateral, positions, 0, moveBps, fee, lots[0]!);
        } else if (safe.kind === "survives") {
          expect(afterMove(collateral, positions, 0, moveBps)).toBeGreaterThan(0n);
        } else {
          expect(safe.kind).toBe("cannot");
          const held = abs(positions[0]!.size);
          expect(afterMove(collateral, positions, 0, moveBps, held, fee)).toBeLessThanOrEqual(0n);
        }
      }
    }
    expect(moves).toBeGreaterThan(100);
    expect(cuts).toBeGreaterThan(60);
  });
});
