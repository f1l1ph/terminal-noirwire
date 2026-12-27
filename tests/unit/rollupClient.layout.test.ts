import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { keypairOwnerSigner } from "@/lib/wallet/ownerSigner";
import { RollupTradingClient } from "@/lib/trading/rollupClient";
import type { RollupSession, TraderClientLike } from "@/lib/rollup/session";
import { MOVING_REASON, watchLayout } from "@/lib/rollup/layout";
import { LAYOUT_WORD } from "@/lib/rollup/sdkNext";
import type { View } from "@/lib/rollup/sdk";
import { memoryStore, PERP_MARKET, singleMarketDeployment } from "./support/rollupFixtures";
import { NEXT_WALLET as WALLET, nextResult } from "./support/nextLayoutFixtures";

const done = () => nextResult({ cancelled: 1n });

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
    deployment: singleMarketDeployment(),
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
    marketSettingsLookup: (id) => (id === PERP_MARKET.id ? PERP_MARKET : undefined),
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
