import { describe, expect, it } from "vitest";
import {
  Keypair,
  type Connection,
  type PublicKey,
  type TransactionInstruction,
} from "@solana/web3.js";
import {
  freshOrderKeys,
  PACKAGE_PROGRAM_ID,
  randomSecret,
  TRIGGER_KIND_CODE,
  TraderClient,
} from "@/lib/rollup/sdk";
import { AddressesV4, EXIT_KIND, HOME_PAGES_ON } from "@noirwire/orderbook";
import {
  carriedSpecOf,
  carriedSpecsOf,
  exitSpecOf,
  NEXT_COMPUTE_UNITS,
  nextComputeRequest,
  nextRootOf,
  NextLayoutCalls,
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

/** A root record with perp markets 0 and 9 (two risk pages), the pool on and market 0 extended. */
function rootRecord(): Uint8Array {
  const data = Buffer.alloc(256);
  data.write("nwroot4_", 0, "latin1");
  data.writeUInt8(1, 8);
  const perps = (1n << 0n) | (1n << 9n);
  data.writeBigUInt64LE(perps, 16);
  data.writeBigUInt64LE(perps, 24);
  data.writeUInt32LE(0xff, 32);
  data.writeUInt8(HOME_PAGES_ON, 36);
  data.writeBigUInt64LE(1n << 0n, 64);
  return new Uint8Array(data);
}

type SdkInner = Record<string, unknown> & { end(watched: unknown): void };

/**
 * The terminal's client as a session on the next layout builds it, with the
 * package's own send replaced by a recorder: every transaction a keyed call
 * would sign is kept, compute request and all, and nothing is sent.
 */
function recordingClient(root: Uint8Array) {
  const programId = PACKAGE_PROGRAM_ID;
  const rootAddress = new AddressesV4(programId).root4;
  const connection = {
    getAccountInfo: async (address: PublicKey) =>
      address.equals(rootAddress) ? { data: Buffer.from(root) } : null,
  } as unknown as Connection;
  const calls = new NextLayoutCalls(programId, nextRootOf(root).pages);
  const client = new TraderClient(
    connection,
    connection,
    Keypair.generate().publicKey,
    freshOrderKeys(new Uint8Array(32).fill(7)),
    programId,
    { push: false, instructions: calls, computeUnits: NEXT_COMPUTE_UNITS },
  );
  const sent: TransactionInstruction[][] = [];
  const result = {
    clientOrderId: 1n,
    orderSeq: 0n,
    filled: 0n,
    filledNotional: 0n,
    rested: 0n,
    cancelled: 0n,
    fee: 0n,
    kind: 1,
    status: 1,
    code: 0,
  };
  const inner = (client as unknown as { inner: SdkInner }).inner;
  Object.assign(inner, {
    perpMarkets: async () => [0, 9],
    checkAgainstMarket: async () => {},
    onRollupTime: (
      _now: unknown,
      seconds: number,
      attempt: (clock: () => number, within: number) => unknown,
    ) => attempt(() => 0, seconds),
    watermark: async () => ({ results: [] }),
    confirmed: async (
      watched: unknown,
      _now: unknown,
      _waits: unknown,
      instructions: () => TransactionInstruction[],
    ) => {
      sent.push(instructions());
      inner.end(watched);
      return { result, view: { results: [] }, sentAt: 0, resultAt: 0 };
    },
  });
  return { client, calls, sent };
}

/** What an outsider can tell a transaction by: the accounts it names and whether each is written, and its compute request. */
function publicFace(transaction: TransactionInstruction[], hidden: readonly PublicKey[]) {
  const [request, ...rest] = transaction;
  const accounts = new Set<string>();
  for (const instruction of rest) {
    for (const meta of instruction.keys) {
      if (meta.isSigner || hidden.some((key) => key.equals(meta.pubkey))) continue;
      accounts.add(`${meta.pubkey.toBase58()}:${meta.isWritable ? "w" : "r"}`);
    }
  }
  return {
    request: { program: request.programId.toBase58(), data: request.data.toString("hex") },
    instructions: transaction.length,
    accounts: [...accounts].sort(),
  };
}

describe("every call signed with an order key on the next layout", () => {
  it("names the same public accounts and asks for the same compute, whatever the call", async () => {
    const market = 0;
    const { client, calls, sent } = recordingClient(rootRecord());
    const secret = randomSecret();
    const order = { side: 0, orderType: 0, price: 1n, size: 10n, reduceOnly: false, secret };
    const exit: NextExit = { kind: "stopLoss", trigger: 1n, worst: 1n, size: 0n, secret };
    calls.carryExits(secret, [exit], order.size);
    await client.placeOrder(market, order);
    calls.release(secret);
    await client.cancelOrder(market, 5n);
    await client.cancelAll(market);
    await client.syncView(market);
    await client.listExits(market).catch(() => null);
    await client.replaceExit(market, 21n, exitSpecOf(exit));
    calls.aimCancel(market, "stopLoss", 21n);
    await client.cancelTrigger(market, TRIGGER_KIND_CODE.stopLoss);
    await client.cancelExits(market);
    await client.setTrigger(market, {
      kind: TRIGGER_KIND_CODE.stopLoss,
      triggerPrice: 1n,
      worstPrice: 1n,
      size: 0n,
      secret,
    });

    expect(sent).toHaveLength(9);
    // The market's exit heap is sealed: no outsider reads it or its signatures.
    const sealedHeap = new AddressesV4(PACKAGE_PROGRAM_ID).heap(market);
    const faces = sent.map((transaction) => publicFace(transaction, [sealedHeap]));
    expect(faces[0].request).toEqual({
      program: "ComputeBudget111111111111111111111111111111",
      data: nextComputeRequest().data.toString("hex"),
    });
    for (const face of faces) expect(face).toEqual(faces[0]);
  });
});

describe("the risk pages a call on the next layout names", () => {
  const pagesNamedOn = async (marketId: number) => {
    const { client, sent } = recordingClient(rootRecord());
    const secret = randomSecret();
    const order = { side: 0, orderType: 0, price: 1n, size: 10n, reduceOnly: false, secret };
    const exit: NextExit = { kind: "stopLoss", trigger: 1n, worst: 1n, size: 0n, secret };
    await client.placeOrder(marketId, order);
    await client.listExits(marketId).catch(() => null);
    await client.replaceExit(marketId, 21n, exitSpecOf(exit));
    await client.cancelExits(marketId);
    const addresses = new AddressesV4(PACKAGE_PROGRAM_ID);
    return sent.map((transaction) =>
      [0, 1, 2, 3, 4, 5, 6].filter((page) =>
        transaction.some((instruction) =>
          instruction.keys.some((meta) => meta.pubkey.equals(addresses.riskPage(page))),
        ),
      ),
    );
  };

  it("is a spot market's own page alone, for an order and the exit calls", async () => {
    expect(await pagesNamedOn(17)).toEqual([[2], [2], [2], [2]]);
  });

  it("is every perp market's page on a perp market", async () => {
    expect(await pagesNamedOn(0)).toEqual([
      [0, 1],
      [0, 1],
      [0, 1],
      [0, 1],
    ]);
  });
});

/** Where the root record holds each market's published exit heap, in growth steps, a byte a market. */
const ROOT_HEAP_STEPS_AT = 192;

describe("an order on the next layout and its market's exit heap", () => {
  const heapOf = (marketId: number) => ({
    pubkey: new AddressesV4(PACKAGE_PROGRAM_ID).heap(marketId),
    isSigner: false,
    isWritable: true,
  });
  const plainOrder = { side: 0, orderType: 0, price: 1n, size: 10n, reduceOnly: false };
  const lastAccountOfOrder = async (root: Uint8Array) => {
    const { client, sent } = recordingClient(root);
    await client.placeOrder(0, plainOrder);
    return sent[0][sent[0].length - 1].keys.at(-1);
  };

  it("names the heap, writable and last, exactly where the root record publishes one, though it carries no exits", async () => {
    const published = rootRecord();
    published[ROOT_HEAP_STEPS_AT] = 1;
    expect(await lastAccountOfOrder(published)).toEqual(heapOf(0));
    expect(await lastAccountOfOrder(rootRecord())).not.toEqual(heapOf(0));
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
