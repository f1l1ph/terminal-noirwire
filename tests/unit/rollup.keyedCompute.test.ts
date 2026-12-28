import { describe, expect, it } from "vitest";
import { Keypair, type Connection, type TransactionInstruction } from "@solana/web3.js";
import { freshOrderKeys, PACKAGE_PROGRAM_ID, TraderClient } from "@/lib/rollup/sdk";
import { EXIT_KIND } from "@noirwire/orderbook";
import {
  carriedSpecOf,
  carriedSpecsOf,
  NEXT_COMPUTE_UNITS,
  nextComputeRequest,
  type NextExit,
} from "@/lib/rollup/sdkNext";

/** The terminal's client over the vendored package's own, with nothing behind its connections. */
const keyedClient = (computeUnits?: number) => {
  const connection = {} as Connection;
  const owner = Keypair.generate().publicKey;
  return new TraderClient(
    connection,
    connection,
    owner,
    freshOrderKeys(new Uint8Array(32).fill(5)),
    PACKAGE_PROGRAM_ID,
    { push: false, ...(computeUnits === undefined ? {} : { computeUnits }) },
  );
};

/** The compute request the package's client puts before every call it signs with an order key. */
const requestOf = (client: TraderClient) =>
  (client as unknown as { inner: { computeRequest?: TransactionInstruction } }).inner
    .computeRequest;

describe("what every order-key transaction opens with", () => {
  it("hands the compute asked for to the package's client, which asks for it on every keyed call", () => {
    const request = requestOf(keyedClient(NEXT_COMPUTE_UNITS));
    expect(request?.programId.toBase58()).toBe("ComputeBudget111111111111111111111111111111");
    expect(request?.data.readUInt32LE(1)).toBe(NEXT_COMPUTE_UNITS);
  });

  it("asks for nothing extra when no figure is given", () => {
    expect(requestOf(keyedClient())).toBeUndefined();
  });

  it("refuses a figure the package does not take, before anything is sent", () => {
    expect(() => keyedClient(0)).toThrow(/computeUnits/);
    expect(() => keyedClient(1_400_001)).toThrow(/computeUnits/);
  });

  it("asks for all the compute one transaction may use on the next layout, one figure for every call", () => {
    expect(NEXT_COMPUTE_UNITS).toBe(1_400_000);
    const request = nextComputeRequest();
    expect(request.programId.toBase58()).toBe("ComputeBudget111111111111111111111111111111");
    expect(request.data.readUInt32LE(1)).toBe(NEXT_COMPUTE_UNITS);
  });
});

describe("an exit as the order that carries it names it", () => {
  const exit = (size: bigint): NextExit => ({
    kind: "takeProfit",
    trigger: 1_000n,
    worst: 990n,
    size,
    secret: new Uint8Array(32),
  });

  it("is the whole of what the order opens when it has no size or the order's size", () => {
    expect(carriedSpecOf(exit(0n), 10n).shareBps).toBeUndefined();
    expect(carriedSpecOf(exit(10n), 10n).flags).toBe(carriedSpecOf(exit(0n), 10n).flags);
    expect(carriedSpecOf(exit(0n), 10n).flags).not.toBe(0);
  });

  it("is its share of the order in basis points otherwise", () => {
    const spec = carriedSpecOf(exit(4n), 10n);
    expect(spec.shareBps).toBe(4_000);
    expect(spec.flags).toBe(0);
    expect(spec.size ?? 0).toBe(0);
  });

  it("never names a share of no basis point", () => {
    expect(carriedSpecOf(exit(1n), 100_000n).shareBps).toBe(1);
  });

  it("names a share the exchange turns back into exactly the lots asked for", () => {
    // The exchange covers floor(lots filled * share / 10000) of a share.
    const covered = (orderLots: bigint, share: number) => (orderLots * BigInt(share)) / 10_000n;
    const sizes = [...Array.from({ length: 120 }, (_, index) => index + 2), 997, 3_001, 10_000];
    for (const lots of sizes.map(BigInt)) {
      for (let asked = 1n; asked < lots; asked += lots > 200n ? lots / 97n : 1n) {
        const share = carriedSpecOf(exit(asked), lots).shareBps ?? 0;
        expect(covered(lots, share)).toBe(asked);
      }
    }
  });
});

describe("the exits one order carries, together", () => {
  const exit = (kind: NextExit["kind"], size: bigint): NextExit => ({
    kind,
    trigger: 1_000n,
    worst: 990n,
    size,
    secret: new Uint8Array(32),
  });
  const takeProfitShare = (specs: ReturnType<typeof carriedSpecsOf>) =>
    (specs ?? [])
      .filter((spec) => spec.kind === EXIT_KIND.takeProfit)
      .reduce((sum, spec) => sum + (spec.shareBps ?? 10_000), 0);

  it("keeps the take profits' shares at or under the whole order, each still closing a lot", () => {
    const specs = carriedSpecsOf([exit("takeProfit", 1n), exit("takeProfit", 2n)], 3n);
    expect(specs).not.toBeNull();
    expect(takeProfitShare(specs)).toBeLessThanOrEqual(10_000);
    for (const spec of specs ?? []) {
      expect((3n * BigInt(spec.shareBps ?? 0)) / 10_000n).toBeGreaterThanOrEqual(1n);
    }
  });

  it("judges each stop loss alone", () => {
    const specs = carriedSpecsOf(
      [exit("takeProfit", 0n), exit("stopLoss", 0n), exit("stopLoss", 2n)],
      3n,
    );
    expect(specs).toHaveLength(3);
  });

  it("names none when the take profits cannot fit in the order", () => {
    expect(carriedSpecsOf([exit("takeProfit", 0n), exit("takeProfit", 0n)], 3n)).toBeNull();
    expect(carriedSpecsOf([exit("takeProfit", 2n), exit("takeProfit", 2n)], 3n)).toBeNull();
  });
});
