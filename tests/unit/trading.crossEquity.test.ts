import { describe, expect, it } from "vitest";
import { summarizeMargin, type PerpExposure } from "@/lib/trading/accountMargin";
import { toFixedPoint } from "@/lib/trading/decimal";
import { MARGIN_NOT_AVAILABLE, type MarginAdapter } from "@/lib/trading/marginAdapter";
import { positionGauge, type MoodInput } from "@/lib/trading/positionMood";
import {
  accountLeverage,
  leverageRatio,
  marginLookup,
  positionRisks,
  positionSafeCut,
  type MarginLookup,
} from "@/lib/trading/positionRisk";
import type { MarketLimits, Position } from "@/lib/trading/types";
import { solPerp } from "./support/marketFixtures";

const USDC = 1_000_000n;
const fp = toFixedPoint;

const SOL = solPerp({ maxLeverage: 10 });
const ETH = solPerp({ id: "NETH-PERP", base: "ETH", maxLeverage: 10 });

const LIMITS: MarketLimits = {
  imBps: 1000,
  mmBps: 500,
  takerFeeBps: 5,
  liqPenaltyBps: 100,
  bandBps: 500,
  minSize: "0.001",
  minNotional: "1",
  positionCap: "1000",
  maxOpenOrders: 32,
};

/** Cross: long 10 SOL bought for 1,000 nUSD. */
const SOL_LONG: Position = {
  market: SOL.id,
  size: "10.000",
  sizeDecimals: 3,
  entryPrice: "100",
  quote: "-1000",
  maintenanceMarginBps: 500,
};

/** Isolated: short 1 ETH sold for 2,000 nUSD, with 400 nUSD of its own margin. */
const ETH_SHORT: Position = {
  market: ETH.id,
  size: "-1.000",
  sizeDecimals: 3,
  entryPrice: "2000",
  quote: "2000",
  maintenanceMarginBps: 500,
};

const COLLATERAL = "200";

const ETH_ISOLATED: MarginAdapter = {
  ...MARGIN_NOT_AVAILABLE,
  position: (market) =>
    market === ETH.id
      ? {
          mode: "isolated",
          bucketMargin: "400",
          size: "-1.000",
          quote: "2000",
          maintenanceBps: 500,
        }
      : null,
};

const settingsOf = (market: string) => [SOL, ETH].find((listed) => listed.id === market);
const ISOLATED_ETH: MarginLookup = marginLookup(ETH_ISOLATED, settingsOf);

const marksAt = (sol: string, eth: string) => (market: string) =>
  market === SOL.id ? sol : market === ETH.id ? eth : null;

function risksAt(sol: string, eth: string, marginOf: MarginLookup = ISOLATED_ETH) {
  const risks = positionRisks([SOL_LONG, ETH_SHORT], COLLATERAL, marksAt(sol, eth), marginOf);
  if (risks === null) throw new Error("expected risks");
  return risks;
}

function leverageOf(risks: ReturnType<typeof risksAt>, market: string): number | null {
  const risk = risks.get(market);
  return risk ? leverageRatio(risk.notionalAtoms, risk.equityAtoms) : null;
}

const cutAt = (sol: string, eth: string, marginOf: MarginLookup = ISOLATED_ETH) =>
  positionSafeCut(
    [SOL_LONG, ETH_SHORT],
    COLLATERAL,
    marksAt(sol, eth),
    SOL.id,
    10,
    LIMITS,
    SOL,
    marginOf,
  );

function exposure(baseLots: bigint, quote: bigint, mark: string | null): PerpExposure {
  return {
    baseLots,
    quoteAtoms: quote * USDC,
    openBidLots: 0n,
    openAskLots: 0n,
    sizePerLot: 1_000_000n,
    mark,
    maxLeverage: 10,
  };
}

function summaryAt(sol: string, eth: string | null, ethIsolated = true) {
  return summarizeMargin(200n * USDC, [
    exposure(10n, -1000n, sol),
    { ...exposure(-1n, 2000n, eth), isolated: ethIsolated },
  ]);
}

/**
 * A seat with 200 nUSD of collateral, a cross SOL long and an isolated ETH
 * short. Cross equity is 200 + SOL's P&L alone: 300 at a SOL mark of 110,
 * 100 at 90. The ETH short's own equity is 400 + its P&L: 600 at 1,800, 200
 * at 2,200.
 */
const CASES = [
  {
    name: "cross in profit, isolated in profit",
    sol: "110",
    eth: "1800",
    crossEquity: 300n,
    move: 2344n,
    solLeverage: 1100 / 300,
    ethEquity: 600n,
    ethLeverage: 3,
    ethMove: 2698n,
    cut: { kind: "survives" },
    available: 190n,
  },
  {
    name: "cross in profit, isolated in loss",
    sol: "110",
    eth: "2200",
    crossEquity: 300n,
    move: 2344n,
    solLeverage: 1100 / 300,
    ethEquity: 200n,
    ethLeverage: 11,
    ethMove: 389n,
    cut: { kind: "survives" },
    available: 190n,
  },
  {
    name: "cross in loss, isolated in profit",
    sol: "90",
    eth: "1800",
    crossEquity: 100n,
    move: 643n,
    solLeverage: 9,
    ethEquity: 600n,
    ethLeverage: 3,
    ethMove: 2698n,
    cut: { kind: "cut", size: "2.346" },
    available: 10n,
  },
  {
    name: "cross in loss, isolated in loss",
    sol: "90",
    eth: "2200",
    crossEquity: 100n,
    move: 643n,
    solLeverage: 9,
    ethEquity: 200n,
    ethLeverage: 11,
    ethMove: 389n,
    cut: { kind: "cut", size: "2.346" },
    available: 10n,
  },
] as const;

describe("a cross position beside an isolated one", () => {
  for (const at of CASES) {
    describe(at.name, () => {
      it("works the cross position's figures from cross equity alone", () => {
        const sol = risksAt(at.sol, at.eth).get(SOL.id);
        expect(sol?.isolated).toBe(false);
        expect(sol?.equityAtoms).toBe(at.crossEquity * USDC);
        // 10,000 * (200 - 1,000 + 10p) = 10p * 500 at p = 84.210526315...
        expect(sol?.liquidation).toEqual({ kind: "price", price: fp("84.210526316") });
        expect(sol?.move).toEqual({ kind: "move", bps: at.move });
        expect(leverageOf(risksAt(at.sol, at.eth), SOL.id)).toBeCloseTo(at.solLeverage, 9);
      });

      it("cuts the cross position to the size cross equity alone survives", () => {
        expect(cutAt(at.sol, at.eth)).toEqual(at.cut);
      });

      it("gives the account leverage of the cross positions alone", () => {
        expect(accountLeverage(risksAt(at.sol, at.eth))).toBeCloseTo(at.solLeverage, 9);
      });

      it("works the isolated position's figures from its own margin", () => {
        const risks = risksAt(at.sol, at.eth);
        const eth = risks.get(ETH.id);
        expect(eth?.isolated).toBe(true);
        expect(eth?.equityAtoms).toBe(at.ethEquity * USDC);
        // 10,000 * (400 + 2,000 - p) = p * 500, rounded down to the 0.01 tick.
        expect(eth?.liquidation).toEqual({ kind: "price", price: fp("2285.71") });
        expect(eth?.move).toEqual({ kind: "move", bps: at.ethMove });
        expect(leverageOf(risks, ETH.id)).toBeCloseTo(at.ethLeverage, 9);
      });

      it("leaves the isolated position out of the collateral available", () => {
        const summary = summaryAt(at.sol, at.eth);
        expect(summary).toEqual({
          kind: "known",
          equity: at.crossEquity * USDC,
          reserved: (at.sol === "110" ? 110n : 90n) * USDC,
          available: at.available * USDC,
        });
      });
    });
  }
});

describe("an isolated position past its own margin", () => {
  it("takes nothing from the collateral available, however far its loss runs", () => {
    // At 2,500 the ETH short has lost 500, 100 more than its margin of 400.
    expect(summaryAt("110", "2500")).toEqual(summaryAt("110", "1800"));
    const eth = risksAt("110", "2500").get(ETH.id);
    expect(eth?.equityAtoms).toBe(-100n * USDC);
    expect(eth?.liquidation).toEqual({ kind: "now" });
    expect(leverageOf(risksAt("110", "2500"), ETH.id)).toBeNull();
    expect(risksAt("110", "2500").get(SOL.id)?.move).toEqual({ kind: "move", bps: 2344n });
  });

  it("needs no fresh mark of its own for the collateral available to be known", () => {
    expect(summaryAt("110", null)).toEqual(summaryAt("110", "1800"));
  });

  it("is still isolated before its own margin has been read, and its own figures are unknown", () => {
    const modeOnly = marginLookup(
      {
        ...MARGIN_NOT_AVAILABLE,
        marketMargin: (market) => ({
          mode: market === ETH.id ? "isolated" : "cross",
          holdsPosition: true,
          hasRestingOrder: false,
          hasExit: false,
          freeDirectSlots: 2,
        }),
      },
      settingsOf,
    );
    const risks = risksAt("110", "1800", modeOnly);
    expect(risks.get(SOL.id)?.equityAtoms).toBe(300n * USDC);
    expect(risks.get(SOL.id)?.move).toEqual({ kind: "move", bps: 2344n });
    expect(risks.get(ETH.id)).toMatchObject({
      isolated: true,
      equityAtoms: null,
      liquidation: { kind: "unknown" },
      move: { kind: "unknown" },
    });
    expect(accountLeverage(risks)).toBeCloseTo(1100 / 300, 9);
  });

  it("offers no account-wide cut on the isolated position itself", () => {
    const cut = positionSafeCut(
      [SOL_LONG, ETH_SHORT],
      COLLATERAL,
      marksAt("110", "2200"),
      ETH.id,
      10,
      LIMITS,
      ETH,
      ISOLATED_ETH,
    );
    expect(cut).toEqual({ kind: "unknown" });
  });
});

describe("every position in cross margin", () => {
  const ALL_CROSS = marginLookup(MARGIN_NOT_AVAILABLE, settingsOf);

  it("shares one equity across both positions, as before", () => {
    // Equity 200 + 100 + 200 = 500.
    const risks = risksAt("110", "1800", ALL_CROSS);
    expect(risks.get(SOL.id)?.equityAtoms).toBe(500n * USDC);
    expect(risks.get(ETH.id)?.equityAtoms).toBe(500n * USDC);
    expect(risks.get(ETH.id)?.isolated).toBe(false);
    expect(risks.get(SOL.id)?.liquidation).toEqual({
      kind: "price",
      price: fp("72.631578948"),
    });
    expect(leverageOf(risks, SOL.id)).toBeCloseTo(1100 / 500, 9);
    expect(accountLeverage(risks)).toBeCloseTo(2900 / 500, 9);
    expect(cutAt("110", "1800", ALL_CROSS)).toEqual({ kind: "survives" });
  });

  it("is what the figures are with no margin modes given", () => {
    const given = risksAt("110", "1800", ALL_CROSS);
    const none = positionRisks([SOL_LONG, ETH_SHORT], COLLATERAL, marksAt("110", "1800"));
    expect(none).toEqual(given);
  });

  it("counts both in the collateral available", () => {
    // 500 less initial margin of 110 and 180.
    expect(summaryAt("110", "1800", false)).toEqual({
      kind: "known",
      equity: 500n * USDC,
      reserved: 290n * USDC,
      available: 210n * USDC,
    });
  });
});

describe("the danger gauge beside an isolated position", () => {
  const input = (positions: Position[], marginOf?: MarginLookup): MoodInput => ({
    positions,
    collateral: COLLATERAL,
    exposureUnreadable: false,
    marks: {
      [SOL.id]: { price: "90", time: 0 },
      [ETH.id]: { price: "2200", time: 0 },
    },
    now: 0,
    trigger: () => null,
    entryLiquidation: () => null,
    marginOf,
  });

  it("measures the cross position against the line its card shows", () => {
    const alone = positionGauge(input([SOL_LONG]), SOL.id);
    const beside = positionGauge(input([SOL_LONG, ETH_SHORT], ISOLATED_ETH), SOL.id);
    expect(alone?.dangerBps).not.toBeNull();
    expect(beside?.dangerBps).toBe(alone?.dangerBps);
  });
});
