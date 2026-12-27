import { describe, expect, it } from "vitest";
import { Keypair, TransactionInstruction, type Connection } from "@solana/web3.js";
import {
  freshOrderKeys,
  openKeyedCallsWith,
  PACKAGE_PROGRAM_ID,
  TraderClient,
} from "@/lib/rollup/sdk";
import { EXIT_KIND, TraderClient as SdkTraderClient } from "@noirwire/orderbook";
import {
  carriedSpecOf,
  carriedSpecsOf,
  nextComputeRequest,
  type NextExit,
} from "@/lib/rollup/sdkNext";

const instruction = () =>
  new TransactionInstruction({ programId: Keypair.generate().publicKey, keys: [] });

/** The terminal's client over the vendored package's own, with nothing behind its connections. */
const keyedClient = (before?: () => TransactionInstruction[]) => {
  const connection = {} as Connection;
  const owner = Keypair.generate().publicKey;
  return new TraderClient(
    connection,
    connection,
    owner,
    freshOrderKeys(new Uint8Array(32).fill(5)),
    PACKAGE_PROGRAM_ID,
    { push: false, ...(before ? { before } : {}) },
  );
};

describe("what every order-key transaction opens with", () => {
  it("puts the given instructions before the call's own, and passes the rest through", async () => {
    const own = instruction();
    const first = instruction();
    const seen: unknown[] = [];
    const client = {
      tag: "client",
      keyedCall(
        this: { tag: string },
        kind: number,
        expiry: number,
        waits: string,
        build: (use: string) => TransactionInstruction[],
        now: number,
      ) {
        seen.push(this.tag, kind, expiry, waits, now);
        return build("key");
      },
    };
    expect(openKeyedCallsWith(client, () => [first])).toBe(true);
    const built = client.keyedCall(1, 30, "waits", () => [own], 7);
    expect(built).toEqual([first, own]);
    expect(seen).toEqual(["client", 1, 30, "waits", 7]);
  });

  it("changes nothing on a client that has no such path", () => {
    expect(openKeyedCallsWith({}, () => [instruction()])).toBe(false);
  });

  it("reaches the place the vendored package builds every keyed transaction", () => {
    const client = keyedClient(() => [nextComputeRequest()]);
    expect(client).toBeInstanceOf(TraderClient);
  });

  it("refuses to make a client whose orders would go without the compute asked for", () => {
    const prototype = SdkTraderClient.prototype as unknown as { keyedCall?: unknown };
    const keyedCall = prototype.keyedCall;
    expect(typeof keyedCall).toBe("function");
    delete prototype.keyedCall;
    try {
      expect(() => keyedClient(() => [nextComputeRequest()])).toThrow(/compute/);
      expect(() => keyedClient()).not.toThrow();
    } finally {
      prototype.keyedCall = keyedCall;
    }
  });

  it("asks for all the compute one transaction may use on the next layout", () => {
    const request = nextComputeRequest();
    expect(request.programId.toBase58()).toBe("ComputeBudget111111111111111111111111111111");
    expect(request.data.readUInt32LE(1)).toBe(1_400_000);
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
