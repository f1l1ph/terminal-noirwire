import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { deriveOrderKey } from "@noirwire/orderbook";
import { bytesToHex } from "@/lib/wallet/index";
import { MAINNET_PINS } from "@/lib/rollup/pins";
import { deriveLegacyOrderSeed, deriveOrderSeed } from "@/lib/rollup/keys";
import type { DeploymentOverrides, PublicDeployment } from "@/lib/rollup/deployment";
import type { WalletIdentity } from "@/lib/trading/types";
import { keypairOwnerSigner } from "@/lib/wallet/ownerSigner";
import {
  freshOrderKeys,
  MARKET_KIND_CODE,
  PACKAGE_PROGRAM_ID,
  VIEW_NOT_READABLE_MESSAGE,
  type SignMessage,
} from "@/lib/rollup/sdk";
import { LAYOUT_WORD, NEXT_GATE, NextLayoutCalls } from "@/lib/rollup/sdkNext";
import type { NextRoot } from "@/lib/rollup/nextLayoutRead";
import { memoryStore } from "./support/rollupFixtures";

const QUOTE_MINT = Keypair.generate().publicKey.toBase58();
const BASE_MINT = Keypair.generate().publicKey.toBase58();
const EXCHANGE_MINTS = [QUOTE_MINT, BASE_MINT];
const COLLATERAL_CUSTODY_NONCE = 0x0bad_cafe_0000_0001n;

type DeploymentMarket = PublicDeployment["markets"][number];

const PERP: DeploymentMarket = {
  marketId: 0,
  symbol: "NSOL-PERP",
  kind: "perp",
  market: Keypair.generate().publicKey.toBase58(),
  tape: Keypair.generate().publicKey.toBase58(),
  priceFeed: Keypair.generate().publicKey.toBase58(),
  baseToken: null,
  quoteToken: { symbol: "nUSD", mint: QUOTE_MINT, decimals: 6 },
  baseDecimals: 9,
  quoteDecimals: 6,
  lotSize: "1000000",
  tick: "100",
};

const SPOT: DeploymentMarket = {
  ...PERP,
  marketId: 2,
  symbol: "NSOL-NUSD",
  kind: "spot",
  baseToken: { symbol: "nSOL", mint: BASE_MINT, decimals: 9 },
};

/** The market accounts the rollup holds, by market id, as the package decodes them. */
const CHAIN = new Map([
  [0, chainMarket(0, MARKET_KIND_CODE.perp, 0)],
  [2, chainMarket(2, MARKET_KIND_CODE.spot, 1)],
]);

function chainMarket(marketId: number, kind: number, baseToken: number) {
  return {
    header: { tag: "nwmarket", ready: true, marketId, bump: 0 },
    params: { marketId, kind, baseLot: 1_000_000n, tick: 100n, baseToken, quoteToken: 0 },
    baseSymbol: "NSOL",
    quoteSymbol: "NUSD",
    capacity: 1024,
  };
}

function deployment(
  markets: DeploymentMarket[],
  programId = PACKAGE_PROGRAM_ID.toBase58(),
  network = "devnet",
) {
  return {
    network,
    programId,
    solanaRpcUrl: "https://solana.example",
    rollupRpcUrl: "https://rollup.example",
    rollupWsUrl: "wss://rollup.example",
    exchange: Keypair.generate().publicKey.toBase58(),
    stats: Keypair.generate().publicKey.toBase58(),
    markets,
  };
}

interface Stage {
  markets?: DeploymentMarket[];
  programId?: string;
  network?: string;
  identityAnswer?: () => Response;
  overrides?: DeploymentOverrides;
  view?: () => Promise<{ orderKeys: PublicKey[] }>;
  /** Trade as a mainnet session does: the network-checked wallet signer, and no wallet secret. */
  mainnetSigner?: boolean;
  /** The exchange account's layout word; none by default. */
  layoutWord?: number;
  /** What the next layout's root record states when read; nothing switched on by default. */
  root?: () => NextRoot;
  now?: () => number;
}

const QUIET_ROOT: NextRoot = {
  gates: 0,
  profitWaitSeconds: 0,
  pages: { riskPages: [0], perps: [0], poolPages: undefined, withExt: [], principal: false },
};

const memorySeeds = () => {
  const seeds = new Map<string, Uint8Array>();
  return {
    load: async (owner: string) => seeds.get(owner) ?? null,
    create: async (owner: string) => {
      const seed = crypto.getRandomValues(new Uint8Array(32));
      seeds.set(owner, seed);
      return seed;
    },
  };
};

async function build(owner: Keypair, stage: Stage = {}) {
  vi.stubGlobal("window", { localStorage: memoryStore() });
  const installed: string[][] = [];
  const installedOnNext: boolean[] = [];
  let signer: SignMessage | null = null;
  const view = stage.view ?? (async () => ({ orderKeys: [] as PublicKey[] }));

  vi.doMock("@/lib/rollup/nextLayoutRead", () => ({
    readNextRoot: async () => stage.root?.() ?? QUIET_ROOT,
    readNextMarketState: async () => ({ rows: new Map(), exts: new Map() }),
  }));

  vi.doMock("@/lib/rollup/sdk", async (importOriginal) => {
    const real = await importOriginal<typeof import("@/lib/rollup/sdk")>();
    class FakeTraderClient {
      view = view;
      async ready() {}
      close() {}
    }
    const marketAddresses = new Map(
      [...CHAIN.keys()].map((id) => [
        real.programAddresses(PACKAGE_PROGRAM_ID).market(id).toBase58(),
        id,
      ]),
    );
    return {
      ...real,
      signInWithExpiry: async (_url: string, _reader: PublicKey, signMessage: SignMessage) => {
        signer = signMessage;
        return { token: "session-token-0001", expiresAtMs: Date.now() + 30 * 24 * 60 * 60 * 1000 };
      },
      connectWithToken: () => ({
        getMultipleAccountsInfo: async (addresses: PublicKey[]) =>
          addresses.map((address) => {
            const id = marketAddresses.get(address.toBase58());
            return id === undefined ? null : { data: Uint8Array.of(id) };
          }),
      }),
      connectionTo: () => ({ getAccountInfo: async () => ({ data: new Uint8Array() }) }),
      decodeExchangeAccount: () => ({
        collateralToken: 0,
        tokens: EXCHANGE_MINTS.map((mint, index) => ({
          mint: new PublicKey(mint),
          custodyNonce: COLLATERAL_CUSTODY_NONCE + BigInt(index),
        })),
        layout: stage.layoutWord,
      }),
      decodeMarketAccount: (data: Uint8Array) => CHAIN.get(data[0]),
      installOrderKeys: async (
        _c: unknown,
        _o: unknown,
        keys: { publicKeys: PublicKey[] },
        _programId: unknown,
        onNext = false,
      ) => {
        installed.push(keys.publicKeys.map((key) => key.toBase58()));
        installedOnNext.push(onNext);
      },
      TraderClient: FakeTraderClient,
    };
  });
  const { buildRealSession } = await import("@/lib/rollup/session");
  const body = deployment(stage.markets ?? [PERP, SPOT], stage.programId, stage.network);
  const fetchFn = (async (_url: unknown, init?: RequestInit) =>
    String(init?.body).includes("getIdentity")
      ? (stage.identityAnswer?.() ??
        new Response(JSON.stringify({ result: { identity: MAINNET_PINS.validator } })))
      : new Response(JSON.stringify(body), { status: 200 })) as typeof fetch;
  const address = owner.publicKey.toBase58();
  let wallet: WalletIdentity = { address, secretKeyHex: bytesToHex(owner.secretKey) };
  if (stage.mainnetSigner) {
    const { mainnetOwnerSigner } = await import("@/lib/rollup/mainnetOwner");
    wallet = {
      address,
      signer: mainnetOwnerSigner(keypairOwnerSigner(owner), "https://solana-rpc.example", {
        solana: { getGenesisHash: async () => MAINNET_PINS.solanaGenesis },
        rollupIdentity: async () => MAINNET_PINS.validator,
      }),
    };
  }
  const session = buildRealSession(wallet, {
    simUrl: "https://sim-session.example",
    fetchFn,
    overrides: stage.overrides,
    seeds: memorySeeds(),
    ...(stage.now ? { now: stage.now } : {}),
  });
  return { session, installed, installedOnNext, signer: () => signer };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock("@/lib/rollup/sdk");
  vi.doUnmock("@/lib/rollup/nextLayoutRead");
  vi.resetModules();
});

const notOpened = async () => {
  throw new Error(VIEW_NOT_READABLE_MESSAGE);
};

const symbolsOf = async (built: ReturnType<typeof build>) =>
  (await (await built).session).deployment.markets.map((market) => market.symbol);

describe("buildRealSession: a mainnet build trusts only the pinned collateral", () => {
  it("refuses an exchange whose collateral mint is not the USDC pin", async () => {
    const owner = Keypair.generate();
    const markets = [
      { ...PERP, quoteToken: { symbol: "USDC", mint: MAINNET_PINS.usdcMint, decimals: 6 } },
    ];
    const built = build(owner, {
      view: notOpened,
      markets,
      network: "mainnet",
      programId: MAINNET_PINS.programId,
      overrides: { pins: MAINNET_PINS },
      mainnetSigner: true,
    });
    await expect((await built).session).rejects.toThrow(/collateral/);
  });

  it("asks for no signature when the rollup is run by another validator", async () => {
    const owner = Keypair.generate();
    const markets = [
      { ...PERP, quoteToken: { symbol: "USDC", mint: MAINNET_PINS.usdcMint, decimals: 6 } },
    ];
    const built = await build(owner, {
      view: notOpened,
      markets,
      network: "mainnet",
      programId: MAINNET_PINS.programId,
      overrides: { pins: MAINNET_PINS },
      mainnetSigner: true,
      identityAnswer: () =>
        new Response(JSON.stringify({ result: { identity: owner.publicKey.toBase58() } })),
    });
    await expect(built.session).rejects.toThrow(/is run by/);
    expect(built.signer()).toBeNull();
  });
});

describe("buildRealSession: markets are bound only when the rollup's own market account agrees", () => {
  it("keeps markets whose entry matches the chain", async () => {
    const owner = Keypair.generate();
    expect(await symbolsOf(build(owner, { view: notOpened }))).toEqual(["NSOL-PERP", "NSOL-NUSD"]);
  });

  it("keeps the Exchange's own collateral token, mint and custody nonce, for the funding check", async () => {
    const owner = Keypair.generate();
    const { session } = await build(owner, { view: notOpened });
    const { collateralToken } = await session;
    expect(collateralToken.mint.toBase58()).toBe(QUOTE_MINT);
    expect(collateralToken.custodyNonce).toBe(COLLATERAL_CUSTODY_NONCE);
  });

  it("drops a market whose reported base decimals disagree with this build's pin", async () => {
    const owner = Keypair.generate();
    const markets = [{ ...PERP, baseDecimals: 12 }, SPOT];
    expect(await symbolsOf(build(owner, { view: notOpened, markets }))).toEqual(["NSOL-NUSD"]);
  });

  it("drops markets whose ids were swapped", async () => {
    const owner = Keypair.generate();
    const markets = [
      { ...PERP, marketId: 2 },
      { ...SPOT, marketId: 0 },
    ];
    expect(await symbolsOf(build(owner, { view: notOpened, markets }))).toEqual([]);
  });

  it("drops a market whose lot disagrees with the chain", async () => {
    const owner = Keypair.generate();
    const markets = [{ ...PERP, lotSize: "1000" }, SPOT];
    expect(await symbolsOf(build(owner, { view: notOpened, markets }))).toEqual(["NSOL-NUSD"]);
  });

  it("drops a spot market whose base mint is not the one the exchange registered", async () => {
    const owner = Keypair.generate();
    const wrongMint = Keypair.generate().publicKey.toBase58();
    const markets = [
      PERP,
      { ...SPOT, baseToken: { symbol: "nSOL", mint: wrongMint, decimals: 9 } },
    ];
    expect(await symbolsOf(build(owner, { view: notOpened, markets }))).toEqual(["NSOL-PERP"]);
  });

  it("refuses a deployment that names another program", async () => {
    const owner = Keypair.generate();
    const programId = Keypair.generate().publicKey.toBase58();
    const { session } = await build(owner, { view: notOpened, programId });
    await expect(session).rejects.toThrow(/this build trades on/);
  });

  it("refuses a deployment that names another program than the configured override", async () => {
    const owner = Keypair.generate();
    const overrides = { programId: Keypair.generate().publicKey.toBase58() };
    const { session } = await build(owner, { view: notOpened, overrides });
    await expect(session).rejects.toThrow(/this build trades on/);
  });
});

describe("buildRealSession: order keys", () => {
  it("signs in with a signer that refuses anything but a sign-in challenge", async () => {
    const owner = Keypair.generate();
    const built = await build(owner, { view: notOpened });
    await built.session;
    const domain = new TextEncoder().encode("noirwire-terminal/order-key-seed/v1");
    await expect(built.signer()!(domain)).rejects.toThrow();
    const challenge = new TextEncoder().encode(
      `Login to Query Filtering Service\nTimestamp: 1792505080\nUser: ${owner.publicKey.toBase58()}`,
    );
    await expect(built.signer()!(challenge)).resolves.toHaveLength(64);
  });

  it("starts from the fresh keys, installing nothing, when the account is not opened yet", async () => {
    const owner = Keypair.generate();
    const { session, installed } = await build(owner, { view: notOpened });
    const fresh = freshOrderKeys(deriveOrderSeed(owner)).publicKeys.map((key) => key.toBase58());
    expect((await session).orderKeyPublicKeys).toEqual(fresh);
    expect(installed).toEqual([]);
  });

  it("replaces keys installed under the earlier, signature-based seed with keys from the new one", async () => {
    const owner = Keypair.generate();
    const legacy = freshOrderKeys(deriveLegacyOrderSeed(owner)).publicKeys;
    const { session, installed } = await build(owner, {
      view: async () => ({ orderKeys: legacy }),
    });
    const fresh = freshOrderKeys(deriveOrderSeed(owner)).publicKeys.map((key) => key.toBase58());
    expect((await session).orderKeyPublicKeys).toEqual(fresh);
    expect(installed).toEqual([fresh]);
  });

  it("replaces keys with the next layout's call while the exchange runs the next layout", async () => {
    const owner = Keypair.generate();
    const legacy = freshOrderKeys(deriveLegacyOrderSeed(owner)).publicKeys;
    const { session, installedOnNext } = await build(owner, {
      view: async () => ({ orderKeys: legacy }),
      layoutWord: LAYOUT_WORD.next,
    });
    await session;
    expect(installedOnNext).toEqual([true]);
  });

  it("replaces keys with the current layout's call while the exchange runs the current layout", async () => {
    const owner = Keypair.generate();
    const legacy = freshOrderKeys(deriveLegacyOrderSeed(owner)).publicKeys;
    const { session, installedOnNext } = await build(owner, {
      view: async () => ({ orderKeys: legacy }),
      layoutWord: LAYOUT_WORD.current,
    });
    await session;
    expect(installedOnNext).toEqual([false]);
  });

  it("keeps the account's own keys from the new seed, installing nothing", async () => {
    const owner = Keypair.generate();
    const inView = [5, 1, 2, 7].map(
      (index) => deriveOrderKey(deriveOrderSeed(owner), index).publicKey,
    );
    const { session, installed } = await build(owner, {
      view: async () => ({ orderKeys: inView }),
    });
    expect((await session).orderKeyPublicKeys).toEqual(inView.map((key) => key.toBase58()));
    expect(installed).toEqual([]);
  });

  it("keeps the sign-in token out of the error of a build that fails after signing in", async () => {
    const owner = Keypair.generate();
    const { session } = await build(owner, {
      view: async () => {
        throw new TypeError("fetch failed for https://rollup.example/?token=session-token-0001");
      },
    });
    const failure = await session.catch((error: Error) => error);
    expect((failure as Error).message).not.toContain("session-token-0001");
  });

  it("fails the build, rather than using fresh keys, when the view read itself fails", async () => {
    const owner = Keypair.generate();
    const { session, installed } = await build(owner, {
      view: async () => {
        throw new TypeError("fetch failed");
      },
    });
    await expect(session).rejects.toThrow("fetch failed");
    expect(installed).toEqual([]);
  });
});

describe("buildRealSession: the next layout's settings", () => {
  it("reads the root record again as it ages, so the next order names pages opened since", async () => {
    const owner = Keypair.generate();
    let clock = Date.now();
    let root = QUIET_ROOT;
    const { session } = await build(owner, {
      layoutWord: LAYOUT_WORD.next,
      root: () => root,
      now: () => clock,
    });
    const built = await session;
    const next = built.next;
    if (!next) throw new Error("the session runs the next layout");
    expect(built.triggersLive).toBe(false);

    const opened: NextRoot = {
      gates: NEXT_GATE.attachedExits | NEXT_GATE.profitWait,
      profitWaitSeconds: 3_600,
      pages: {
        riskPages: [0],
        perps: [0],
        poolPages: Array.from({ length: 8 }, (_, page) => page),
        withExt: [0],
        principal: true,
      },
    };
    root = opened;
    await next.refresh?.();
    expect(next.pages).toEqual(QUIET_ROOT.pages);

    clock += 15_001;
    await next.refresh?.();
    expect(next.pages).toEqual(opened.pages);
    expect(next.gates).toBe(opened.gates);
    expect(next.profitWaitSeconds).toBe(3_600);
    expect(built.triggersLive).toBe(true);

    const key = Keypair.generate().publicKey;
    const call = {
      orderKey: key,
      owner: key,
      expiresAt: 0n,
      replacement: key,
      clientOrderId: 1n,
      marketId: 0,
    };
    const order = {
      side: 0,
      orderType: 0,
      price: 1n,
      size: 1n,
      reduceOnly: false,
      secret: new Uint8Array(16),
      expiry: 0n,
    };
    const named = (instruction: { keys: { pubkey: PublicKey }[] }) =>
      instruction.keys.map((meta) => meta.pubkey.toBase58());
    expect(named(next.calls.placeOrder(call, order))).toEqual(
      named(new NextLayoutCalls(next.calls.programId, opened.pages).placeOrder(call, order)),
    );
  });
});
