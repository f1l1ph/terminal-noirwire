import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { keypairOwnerSigner } from "@/lib/wallet/ownerSigner";
import { RollupTradingClient } from "@/lib/trading/rollupClient";
import type { RollupSession, TraderClientLike } from "@/lib/rollup/session";
import type { PublicDeployment } from "@/lib/rollup/deployment";
import type { MarketInfo } from "@/lib/market-data/types";
import type { WalletIdentity } from "@/lib/trading/types";
import { MOVING_REASON, watchLayout } from "@/lib/rollup/layout";
import { LAYOUT_WORD } from "@/lib/rollup/sdkNext";
import { RESULT_STATUS_CODE, type OrderResult, type Timing, type View } from "@/lib/rollup/sdk";
import { memoryStore } from "./support/rollupFixtures";

const PERP: MarketInfo = {
  id: "NSOL-PERP",
  kind: "perp",
  base: "SOL",
  quote: "nUSD",
  tickSize: "0.010000",
  lotSize: "0.001000",
  maxLeverage: 10,
  markPrice: "150.000000",
  markPriceUpdatedAtMs: Date.now(),
  change24hPercent: 0,
  volume24h: "0",
  openInterest: "0",
};

const DEPLOYMENT: PublicDeployment = {
  network: "localnet",
  programId: Keypair.generate().publicKey.toBase58(),
  solanaRpcUrl: "http://127.0.0.1:8899",
  rollupRpcUrl: "http://127.0.0.1:6699",
  rollupWsUrl: "ws://127.0.0.1:6700",
  exchange: Keypair.generate().publicKey.toBase58(),
  stats: Keypair.generate().publicKey.toBase58(),
  markets: [
    {
      marketId: 0,
      symbol: "NSOL-PERP",
      kind: "perp",
      market: Keypair.generate().publicKey.toBase58(),
      tape: Keypair.generate().publicKey.toBase58(),
      priceFeed: Keypair.generate().publicKey.toBase58(),
      baseToken: null,
      quoteToken: { symbol: "nUSD", mint: Keypair.generate().publicKey.toBase58(), decimals: 6 },
      baseDecimals: 9,
      quoteDecimals: 6,
      lotSize: "1000000",
      tick: "100",
    },
  ],
};

const WALLET: WalletIdentity = { address: "owner-address", secretKeyHex: "aa".repeat(64) };

const done = (): OrderResult & Timing =>
  ({
    sentAt: 0,
    resultAt: 1,
    clientOrderId: 1n,
    orderSeq: 0n,
    filled: 0n,
    filledNotional: 0n,
    rested: 0n,
    cancelled: 1n,
    fee: 0n,
    kind: 10,
    status: RESULT_STATUS_CODE.done,
    code: 0,
  }) as unknown as OrderResult & Timing;

function setup(word: number | null | "unreadable") {
  const sent: string[] = [];
  const unused = async () => {
    throw new Error("unused");
  };
  const client: TraderClientLike = {
    view: async () => ({ orderKeys: [], results: [], resultsWritten: 0 }) as unknown as View,
    subscribeView: () => async () => {},
    placeOrder: unused,
    cancelOrder: async () => {
      sent.push("cancelOrder");
      return done();
    },
    cancelAll: async () => {
      sent.push("cancelAll");
      return done();
    },
    syncView: unused,
    transferBetweenBalances: unused,
  };
  const session: RollupSession = {
    owner: keypairOwnerSigner(Keypair.generate()),
    orderKeyPublicKeys: [],
    client,
    deployment: DEPLOYMENT,
    tokenIndexBySymbol: new Map([["nUSD", 0]]),
    collateralToken: { mint: Keypair.generate().publicKey, custodyNonce: 0n },
    gate: Keypair.generate().publicKey,
    layout: watchLayout(async () => {
      if (word === "unreadable") throw new Error("down");
      return word;
    }),
    tokenExpiresAtMs: Number.MAX_SAFE_INTEGER,
    saveKeyCheckpoint: () => {},
    resyncKeys: () => {},
    close: () => {},
  };
  const rollup = new RollupTradingClient({
    simUrl: "http://sim.test",
    marketSettingsLookup: (id) => (id === "NSOL-PERP" ? PERP : undefined),
    storage: memoryStore(),
    buildSession: async () => session,
  });
  return { rollup, sent };
}

describe("the layout the trading client follows", () => {
  it("reports what the exchange account says", async () => {
    expect(await setup(LAYOUT_WORD.current).rollup.layoutOf(WALLET)).toBe("current");
    expect(await setup(LAYOUT_WORD.next).rollup.layoutOf(WALLET)).toBe("next");
    expect(await setup(LAYOUT_WORD.moving).rollup.layoutOf(WALLET)).toBe("moving");
    expect(await setup("unreadable").rollup.layoutOf(WALLET)).toBe("unknown");
  });

  it("sends nothing while the exchange is moving", async () => {
    const { rollup, sent } = setup(LAYOUT_WORD.moving);
    const all = await rollup.cancelAllInMarket(WALLET, "NSOL-PERP");
    const one = await rollup.cancelOrder(WALLET, "NSOL-PERP", "7");
    expect(sent).toEqual([]);
    expect(JSON.stringify(all)).toContain(MOVING_REASON);
    expect(JSON.stringify(one)).toContain(MOVING_REASON);
  });

  it.each([LAYOUT_WORD.current, "unreadable" as const])("sends as before on %s", async (word) => {
    const { rollup, sent } = setup(word);
    await rollup.cancelAllInMarket(WALLET, "NSOL-PERP");
    expect(sent).toEqual(["cancelAll"]);
  });
});
