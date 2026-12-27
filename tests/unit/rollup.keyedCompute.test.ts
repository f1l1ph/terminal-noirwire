import { describe, expect, it } from "vitest";
import { Keypair, TransactionInstruction } from "@solana/web3.js";
import { openKeyedCallsWith } from "@/lib/rollup/sdk";
import { carriedSpecOf, nextComputeRequest, type NextExit } from "@/lib/rollup/sdkNext";

const instruction = () =>
  new TransactionInstruction({ programId: Keypair.generate().publicKey, keys: [] });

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
});
