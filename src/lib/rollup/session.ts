import type { Connection } from "@solana/web3.js";
import { PublicKey } from "@solana/web3.js";
import { isMainnetBuild } from "../network";
import type { FundingTerms, WalletIdentity } from "../trading/types";
import { browserLocalStorage } from "../wallet/index";
import { isWalletDecline } from "../wallet/declined";
import { StaleSigner, type OwnerSigner } from "../wallet/ownerSigner";
import { NetworkRefused } from "./networkCheck";
import { secretOwner, type DerivedOrderSeeds } from "../wallet/secretSigner";
import { loadCheckpoint, saveCheckpoint } from "./checkpointStore";
import { assertRollupIdentity } from "./identity";
import {
  fetchDeployment,
  usesOwnerMessages,
  type DeploymentOverrides,
  type PublicDeployment,
} from "./deployment";
import { installOrderKeysSigned } from "./ownerMessages";
import { isMainnetOwnerSigner } from "./mainnetOwner";
import {
  LAYOUT_FRESH_MS,
  layoutOfWord,
  MOVING_REASON,
  watchLayout,
  type ExchangeLayout,
  type LayoutWatch,
} from "./layout";
import { fundingTermsOf, marketMatchesChain } from "./markets";
import { readNextMarketState, readNextRoot, type NextRoot } from "./nextLayoutRead";
import { nextMarketsFrom, type NextMarket } from "./nextMarkets";
import {
  decodeNextView,
  gateOpen,
  NEXT_GATE,
  NEXT_COMPUTE_UNITS,
  NEXT_LAUNCH_BASES,
  NextLayoutCalls,
  type ExitSpec,
  type ListedExitFacts,
  type NextPages,
  type NextViewRead,
} from "./sdkNext";
import {
  deviceOrderKeys,
  moveOrderKeysHere,
  QUICK_KEY_SEARCH,
  viewDerivesFromSeed,
  type DeviceOrderKeys,
  type DeviceSeeds,
  type OrderKeyStatus,
} from "./orderKeySetup";
import { loadOrderSeed, createOrderSeed } from "./orderSeedStore";
import { clearSignInToken, signedInReader, type SignedIn } from "./signInToken";
import { redactToken, scrubError } from "./redact";
import {
  checkpointOf,
  connectionTo,
  connectWithToken,
  decodeExchangeAccount,
  decodeMarketAccount,
  freshOrderKeys,
  installOrderKeys,
  isKeysNotFromSeed,
  isMakersListed,
  orderKeyAt,
  orderKeyPublicKeys,
  orderKeysFromCheckpoint,
  PACKAGE_PROGRAM_ID,
  programAddresses,
  signInWithExpiry,
  ORDER_KEY_SLOTS,
  TraderClient,
  isViewNotReadable,
  viewKeysDeriveFrom,
  type CustodyToken,
  type OrderKeyManager,
  type OrderResult,
  type Placed,
  type Timing,
  type View,
  type Withdrawn,
} from "./sdk";

/** The slice of `./sdk`'s `TraderClient` this module needs; a fake of this shape is what unit tests inject. */
export interface TraderClientLike {
  view(): Promise<View>;
  subscribeView(onChange: (view: View) => void): () => Promise<void>;
  /** Optional: only the real SDK client (0.5.0+) has these; a unit-test fake may omit them. */
  ready?(): Promise<void>;
  close?(): void;
  placeOrder(
    marketId: number,
    order: {
      side: number;
      orderType: number;
      price: bigint;
      size: bigint;
      reduceOnly: boolean;
      expiry?: bigint;
      secret?: Uint8Array;
    },
    options?: { expirySeconds?: number; pushWaitMs?: number },
  ): Promise<Placed>;
  /** May throw `OutcomeUnknown` (carries `settled`) instead of returning; see `./sdk.ts`. */
  cancelOrder(
    marketId: number,
    orderSeq: bigint,
    expirySeconds?: number,
  ): Promise<OrderResult & Timing>;
  cancelAll(marketId: number, expirySeconds?: number): Promise<OrderResult & Timing>;
  /** Optional: only the real SDK client (0.11.0+) has these; a unit-test fake may omit them. */
  setTrigger?(
    marketId: number,
    trigger: {
      kind: number;
      triggerPrice: bigint;
      worstPrice: bigint;
      size: bigint;
      expiry?: bigint;
      secret: Uint8Array;
    },
    expirySeconds?: number,
  ): Promise<OrderResult & Timing & { secret: Uint8Array }>;
  cancelTrigger?(
    marketId: number,
    kind: number,
    expirySeconds?: number,
  ): Promise<OrderResult & Timing>;
  /** Optional, the next layout's only: the live exits of the position on `marketId`, as the exchange lists them into the owner's own view. */
  listExits?(
    marketId: number,
    expirySeconds?: number,
  ): Promise<OrderResult & Timing & { exits: ListedExitFacts[] }>;
  /** Optional, the next layout's only: replaces the exit `handle` names with `spec`, in one call. */
  replaceExit?(
    marketId: number,
    handle: bigint,
    spec: ExitSpec,
    expirySeconds?: number,
  ): Promise<OrderResult & Timing>;
  /** Optional, the next layout's only: takes back every exit of the position on `marketId` in one call. */
  cancelExits?(marketId: number, expirySeconds?: number): Promise<OrderResult & Timing>;
  /** Optional, the next layout's only: puts market `marketId` in isolated margin, or back in cross. */
  setMarginMode?(
    marketId: number,
    isolated: boolean,
    expirySeconds?: number,
  ): Promise<OrderResult & Timing>;
  /** Optional, the next layout's only: moves `amount` quote atoms into the isolated margin of market `marketId`, or out of it when negative. */
  moveIsolated?(
    marketId: number,
    amount: bigint,
    expirySeconds?: number,
  ): Promise<OrderResult & Timing>;
  syncView(marketId: number, expirySeconds?: number): Promise<OrderResult & Timing>;
  /** Whether the view holds a seat right now: a `sync_view` read back. Optional: only the real SDK client has it; a unit-test fake may omit it. */
  confirmSeat?(expirySeconds?: number): Promise<{ seated: boolean; view: View }>;
  /** Optional: only the real SDK client (0.8.0+) has it; a unit-test fake may omit it. */
  withdrawByKey?(token: CustodyToken, amount: bigint, expirySeconds?: number): Promise<Withdrawn>;
  transferBetweenBalances(
    toCollateral: boolean,
    spotToken: number,
    amount: bigint,
    expirySeconds?: number,
  ): Promise<OrderResult & Timing>;
}

/**
 * What a market account states about trading in it, as the program holds
 * it: ratios in basis points, `minSize` in lots and `minNotional` in quote
 * atoms (price in quote atoms per lot times size in lots).
 */
export interface ChainMarketLimits {
  /** Initial margin ratio. */
  imBps: number;
  /** Maintenance margin ratio. */
  mmBps: number;
  takerFeeBps: number;
  /** What a liquidation takes for every lot it closes, in basis points of the mark. A test fake may omit it. */
  liqPenaltyBps?: number;
  /** How far a crossing price may sit from the mark: a bid above it or an ask below it is refused. */
  bandBps: number;
  minSize: bigint;
  minNotional: bigint;
  /** The most lots one seat may hold on one side, resting orders included. */
  positionCap: bigint;
  maxOpenOrders: number;
}

/** What a session holds only while the exchange runs the next layout. */
export interface NextLayoutSession {
  /** The root record's feature switches (`NEXT_GATE`). */
  gates: number;
  /** How long profit above a seat's principal waits after the last market settles. */
  profitWaitSeconds: number;
  pages: NextPages;
  /** The builder the client's calls go through, which is told the exits an order carries and the handles of exits set. */
  calls: NextLayoutCalls;
  /** Market id -> the market as its accounts stated it when this session was built. */
  markets: ReadonlyMap<number, NextMarket>;
  /** Reads every market's risk row and extension again. A test fake may omit it. */
  readMarkets?(): Promise<ReadonlyMap<number, NextMarket>>;
  /** The owner's view with what only the next layout states in it. A test fake may omit it. */
  readView?(): Promise<NextViewRead>;
  /**
   * Reads the root record again once the last read is older than
   * `LAYOUT_FRESH_MS`, and takes its switches and pages into this session in
   * place, so the next call names what the exchange opened since. A read that
   * fails keeps what was read before. A test fake may omit it.
   */
  refresh?(): Promise<void>;
}

export interface RollupSession {
  /** Set only while the exchange runs the next layout, read when this session was built. */
  next?: NextLayoutSession;
  /** The owner's signer port; the session never holds the owner key itself. */
  owner: OwnerSigner;
  orderKeyPublicKeys: string[];
  client: TraderClientLike;
  deployment: PublicDeployment;
  /** Token symbol -> its index in `Seat.spot[]`, resolved once from the Exchange account (not a market-by-market scan). */
  tokenIndexBySymbol: Map<string, number>;
  /** The rollup connection signed in as the owner, which the transfers read the owner's rollup token account through. A test fake may omit it. */
  reader?: Connection;
  /** The Exchange's collateral token, read from the Exchange account: every funding deposit must name exactly its custody. */
  collateralToken: CustodyToken;
  /** The gate that pays for opening an account, read from the Exchange account and never from the service. */
  gate: PublicKey;
  /** The exchange runs the active seat layout when this session was built, which is when take profit and stop loss exist. A test fake may omit it. */
  triggersLive?: boolean;
  /** Which layout the exchange account says trading runs on, read again as it ages. A test fake may omit it, which reads as unknown. */
  layout?: LayoutWatch;
  /** Market id -> the oldest mark, in seconds, its account accepts an order against (`maxPriceAge`). A test fake may omit it. */
  maxPriceAgeSeconds?: ReadonlyMap<number, number>;
  /** Market id -> its account's maintenance margin ratio in basis points, which decides when a position is liquidated. A test fake may omit it. */
  maintenanceMarginBps?: ReadonlyMap<number, number>;
  /** Market id -> the trading limits its account states, in the program's own units. A test fake may omit it. */
  limits?: ReadonlyMap<number, ChainMarketLimits>;
  /** Market id -> the funding schedule its account states, perpetual markets only. A test fake may omit it. */
  funding?: ReadonlyMap<number, FundingTerms>;
  /** Ids of the markets whose account had the maker list switched on when this session was built. A test fake may omit it. */
  makersListed?: ReadonlySet<number>;
  /** Reads the market account now and says whether its maker list is on; throws when it cannot be read. A test fake may omit it. */
  readMakersListed?: (marketId: number) => Promise<boolean>;
  /** When the rollup sign-in token this session reads with lapses; the session is rebuilt before then. */
  tokenExpiresAtMs: number;
  /** Saves this session's current order-key checkpoint, for the next session to restore from. See checkpointStore.ts. */
  saveKeyCheckpoint(): void;
  /** Brings the idle order keys in line with the keys the view holds, after another tab or device used one. A test fake may omit it. */
  resyncKeys?(view: View): void;
  /** Whether any key the view holds is one this session holds or has handed out and not yet seen confirmed; false means another device took the account over. A test fake may omit it, which counts as holding them. */
  holdsKeysOf?(view: Pick<View, "orderKeys">): boolean;
  /** Whether every key the view holds derives from this device's seed, searched near the session's own checkpoint and the one saved in storage. True means another tab of this browser, not another device, whether or not this session's keys can be brought in step. Only asked on suspicion. A test fake may omit it, which counts as false. */
  keysFromThisSeed?(view: Pick<View, "orderKeys">): boolean;
  /** Whether the session held the account's keys when it was built; false means trading was on another device then. A test fake may omit it, which counts as true. */
  heldAtBuild?: boolean;
  /** Installs four keys this device never handed out, with one owner signature, then makes them this session's live keys. A test fake may omit it. */
  moveKeysHere?(onWait?: (secondsLeft: number) => void): Promise<void>;
  /** Ends the client's background subscription and refreshes (0.5.0+); a no-op for a test fake that omits `close`. */
  close(): void;
}

export interface RollupSessionDeps {
  simUrl: string;
  overrides?: DeploymentOverrides;
  fetchFn?: typeof fetch;
  now?: () => number;
  /** The pause a move waits with before it installs keys; a real timer by default. For tests. */
  sleep?: (ms: number) => Promise<void>;
  /** Where the per-device order seed is kept; this browser's own store by default. */
  seeds?: DeviceSeeds;
  /** Told how the order keys stand while the session is built (a new device reports that trading is elsewhere). */
  onOrderKeys?: (status: OrderKeyStatus) => void;
}

/**
 * The order book program this build signs for, fixed when it is built:
 * NEXT_PUBLIC_ORDERBOOK_PROGRAM_ID when set, the package's own program id
 * otherwise. `/v1/deployment` must report the same one; a service that
 * could name the program could point every address, and every transaction
 * the owner signs, at a program of its choosing.
 */
export function trustedProgramId(overrides: DeploymentOverrides = {}): PublicKey {
  const pinned = overrides.pins?.programId ?? overrides.programId;
  return pinned ? new PublicKey(pinned) : PACKAGE_PROGRAM_ID;
}

/**
 * The sign-in step of building a session failed. It happens before any
 * order exists, so building the session again is the one retry that can
 * never send anything twice.
 */
export class SessionAuthError extends Error {
  constructor(readonly cause: unknown) {
    super(cause instanceof Error ? redactToken(cause.message) : "Sign-in to the rollup failed");
    this.name = "SessionAuthError";
  }
}

/**
 * Whether building the session again is worth doing automatically after a
 * failed sign-in. It is not when the owner refused the wallet prompt, the
 * network check refused to ask the wallet, or the wallet's account changed
 * under the request: repeating any of those would prompt the owner again, or
 * fail the same way, without anyone having asked. The next user action may try.
 */
export function retriesSignIn(cause: unknown): boolean {
  if (cause instanceof NetworkRefused || cause instanceof StaleSigner) return false;
  return !isWalletDecline(cause);
}

interface ExchangeTokens {
  /** The token mint at each index. */
  mints: string[];
  /** The collateral token's mint and custody nonce, which name its custody authority and custody account. */
  collateral: CustodyToken;
  /** The gate that is the fee payer of an account opening. */
  gate: PublicKey;
  /** The exchange's layout word says the active layout is live. */
  layoutLive: boolean;
  /** The layout the exchange account's own word names. */
  layout: ExchangeLayout;
}

/** Takes the root record's switches and pages into a live session's next-layout half, in place, its call builder too. */
function takeNextRoot(next: NextLayoutSession, root: NextRoot): void {
  next.gates = root.gates;
  next.profitWaitSeconds = root.profitWaitSeconds;
  next.pages = root.pages;
  next.calls.setPages(root.pages);
}

/**
 * The Exchange account's registered tokens (public). Read at the program's
 * own Exchange address, not the one `/v1/deployment` names.
 */
async function readExchangeTokens(
  connection: Connection,
  exchangeAddress: PublicKey,
): Promise<ExchangeTokens> {
  const account = await connection.getAccountInfo(exchangeAddress);
  if (!account) throw new Error("the exchange account is not readable here");
  const exchange = decodeExchangeAccount(account.data);
  const collateral = exchange.tokens[exchange.collateralToken];
  if (!collateral) throw new Error("the exchange account names no collateral token");
  return {
    mints: exchange.tokens.map((token) => token.mint.toBase58()),
    collateral: { mint: collateral.mint, custodyNonce: collateral.custodyNonce },
    gate: exchange.gate,
    layoutLive: exchange.layoutState === "live",
    layout: layoutOfWord(exchange.layout),
  };
}

/** The layout word of the Exchange account, or null when the account is not there. */
async function readLayoutWord(
  connection: Connection,
  exchangeAddress: PublicKey,
): Promise<number | null> {
  const account = await connection.getAccountInfo(exchangeAddress);
  return account ? decodeExchangeAccount(account.data).layout : null;
}

/**
 * Matches the Exchange account's mints against every market's own token
 * descriptions (which carry symbol + decimals but not the index
 * `Seat.spot[]` uses) to resolve symbol -> index. One read, not a scan of
 * every market account the way resolving numeric market ids used to
 * require before `/v1/deployment` existed.
 */
function tokenIndicesBySymbol(
  exchangeMints: readonly string[],
  deployment: PublicDeployment,
): Map<string, number> {
  const mintToSymbol = new Map<string, string>();
  for (const market of deployment.markets) {
    mintToSymbol.set(market.quoteToken.mint, market.quoteToken.symbol);
    if (market.baseToken) mintToSymbol.set(market.baseToken.mint, market.baseToken.symbol);
  }
  const bySymbol = new Map<string, number>();
  exchangeMints.forEach((mint, index) => {
    const symbol = mintToSymbol.get(mint);
    if (symbol) bySymbol.set(symbol, index);
  });
  return bySymbol;
}

interface MatchingMarkets {
  markets: PublicDeployment["markets"];
  maxPriceAgeSeconds: Map<number, number>;
  maintenanceMarginBps: Map<number, number>;
  limits: Map<number, ChainMarketLimits>;
  funding: Map<number, FundingTerms>;
  makersListed: Set<number>;
  chains: Map<number, ReturnType<typeof decodeMarketAccount>>;
}

/**
 * The deployment's markets whose entry says the same as the market account
 * the rollup holds at that market's address (see `marketMatchesChain`), with
 * each kept market's own price age limit as its account states it. A market
 * that does not match is left out, and so cannot be traded from here.
 */
async function marketsMatchingChain(
  connection: Connection,
  programId: PublicKey,
  deployment: PublicDeployment,
  exchangeMints: readonly string[],
  launchBases?: ReadonlyMap<string, number>,
): Promise<MatchingMarkets> {
  const matching: MatchingMarkets = {
    markets: [],
    maxPriceAgeSeconds: new Map(),
    maintenanceMarginBps: new Map(),
    limits: new Map(),
    funding: new Map(),
    makersListed: new Set(),
    chains: new Map(),
  };
  if (deployment.markets.length === 0) return matching;
  const addresses = programAddresses(programId);
  const accounts = await connection.getMultipleAccountsInfo(
    deployment.markets.map((market) => addresses.market(market.marketId)),
  );
  deployment.markets.forEach((market, index) => {
    const account = accounts[index];
    if (!account) return;
    let chain: ReturnType<typeof decodeMarketAccount>;
    try {
      chain = decodeMarketAccount(account.data);
    } catch {
      return;
    }
    if (!marketMatchesChain(market, chain, exchangeMints, launchBases)) return;
    matching.markets.push(market);
    matching.chains.set(market.marketId, chain);
    matching.maxPriceAgeSeconds.set(market.marketId, Number(chain.params.maxPriceAge));
    matching.maintenanceMarginBps.set(market.marketId, chain.params.mmBps);
    matching.limits.set(market.marketId, {
      imBps: chain.params.imBps,
      mmBps: chain.params.mmBps,
      takerFeeBps: chain.params.takerFeeBps,
      liqPenaltyBps: chain.params.liqPenaltyBps,
      bandBps: chain.params.bandBps,
      minSize: chain.params.minSize,
      minNotional: chain.params.minNotional,
      positionCap: chain.params.positionCap,
      maxOpenOrders: chain.params.maxOpenOrders,
    });
    const funding = fundingTermsOf(chain);
    if (funding) matching.funding.set(market.marketId, funding);
    if (isMakersListed(chain.params.access)) matching.makersListed.add(market.marketId);
  });
  return matching;
}

/**
 * The owner's view, or null while the account is not opened. A one-shot read,
 * thrown away right after: no benefit from a live result subscription here,
 * so it asks for none. Any other failure is thrown, never mistaken for a
 * missing account.
 */
async function readOwnerView(
  reader: Connection,
  owner: PublicKey,
  keys: OrderKeyManager,
  programId: PublicKey,
): Promise<View | null> {
  try {
    return await new TraderClient(reader, reader, owner, keys, programId, { push: false }).view();
  } catch (error) {
    if (isViewNotReadable(error)) return null;
    throw error;
  }
}

/**
 * The account's live order keys on a test build, whose seed comes from the
 * built-in wallet's secret. No view yet (account not opened): the fresh
 * keys, exactly what `open_trader` will be asked to install. A view whose
 * keys this seed never derived (installed under the earlier,
 * signature-based seed): the owner installs the fresh keys over them with
 * `set_order_keys`, the one way back to keys only this device can derive.
 */
async function derivedOrderKeys(
  reader: Connection,
  owner: OwnerSigner,
  seeds: DerivedOrderSeeds,
  programId: PublicKey,
  checkpoint: ReturnType<typeof loadCheckpoint>,
  install: (fresh: OrderKeyManager) => Promise<void>,
): Promise<OrderKeyManager> {
  const fresh = freshOrderKeys(seeds.seed);
  const existingView = await readOwnerView(reader, owner.publicKey, fresh, programId);
  if (!existingView) return fresh;
  try {
    return orderKeysFromCheckpoint(seeds.seed, existingView, checkpoint, QUICK_KEY_SEARCH);
  } catch (error) {
    if (!isKeysNotFromSeed(error)) throw error;
  }
  if (!viewKeysDeriveFrom(seeds.legacySeed, existingView, QUICK_KEY_SEARCH)) {
    try {
      return orderKeysFromCheckpoint(seeds.seed, existingView, null);
    } catch (error) {
      if (!isKeysNotFromSeed(error)) throw error;
    }
  }
  await install(fresh);
  return fresh;
}

/**
 * Whether the view holds a key this manager holds, or one it handed out as a
 * replacement and has not yet seen confirmed (the swap may have landed). Keys
 * are reused, so a handed-out replacement is the lowest ready index of the
 * pool, not necessarily a recent one: the pool (every index below `nextIndex`,
 * up to `POOL_SCAN_LIMIT`) is derived, and only when no live key matches.
 */
const POOL_SCAN_LIMIT = 512;

export function holdsKeysOf(keys: OrderKeyManager, view: Pick<View, "orderKeys">): boolean {
  const inView = new Set(view.orderKeys.map((key) => key.toBase58()));
  if (keys.publicKeys.some((key) => inView.has(key.toBase58()))) return true;
  const { nextIndex } = keys.checkpoint;
  const poolEnd = Math.min(nextIndex, POOL_SCAN_LIMIT);
  for (let index = 0; index < poolEnd; index += 1) {
    if (inView.has(orderKeyAt(keys.seed, index).toBase58())) return true;
  }
  for (let index = Math.max(poolEnd, nextIndex - ORDER_KEY_SLOTS); index < nextIndex; index += 1) {
    if (inView.has(orderKeyAt(keys.seed, index).toBase58())) return true;
  }
  return false;
}

/** A read the rollup refused for want of a valid token, as opposed to any other failure. */
export const looksUnauthorized = (error: unknown) =>
  error instanceof Error &&
  /\b401\b|unauthori[sz]ed|missing token|invalid token|token (?:expired|invalid)/i.test(
    error.message,
  );

/**
 * Who signs for this session. A mainnet session takes only the signer made
 * by `mainnetOwnerSigner` (the Wallet Standard signer with the network
 * check in front of every signature) and no secret at all; a test build
 * takes a signer, or the built-in wallet's secret, which `secretOwner`
 * refuses on a mainnet build.
 */
function ownerAccessOf(
  wallet: WalletIdentity,
  mainnet: boolean,
): { signer: OwnerSigner; derivedSeeds?: DerivedOrderSeeds } {
  if (mainnet) {
    if (wallet.secretKeyHex !== undefined) {
      throw new Error("A mainnet session never takes a wallet secret.");
    }
    if (!wallet.signer || !isMainnetOwnerSigner(wallet.signer)) {
      throw new Error("A mainnet session signs only through the network-checked wallet signer.");
    }
    return { signer: wallet.signer };
  }
  if (wallet.signer) return { signer: wallet.signer };
  if (wallet.secretKeyHex) return secretOwner({ secretKeyHex: wallet.secretKeyHex });
  throw new Error("This trading client needs the wallet's signer (rollup mode signs through it)");
}

/**
 * Builds a real session, with every error's text scrubbed of the sign-in
 * token (see `buildSession`).
 */
export async function buildRealSession(
  wallet: WalletIdentity,
  deps: RollupSessionDeps,
): Promise<RollupSession> {
  try {
    return await buildSession(wallet, deps);
  } catch (error) {
    throw scrubError(error);
  }
}

/**
 * Fetches the deployment description (`/v1/deployment`), signs in to the
 * rollup (the hosted rollup needs a signed-in token before it will accept a
 * send, not only before a private read, so this happens before anything
 * else, not lazily on first trade: the owner's wallet is asked only when
 * this device holds no unexpired token for it) and recovers the live order
 * keys: on mainnet from this device's random seed, on a test build from the
 * seed the built-in wallet derives; from a saved checkpoint when one exists,
 * from the view's own key list otherwise, or a fresh set when there is no
 * view yet (the keys `open_trader` will be given). Only the markets whose
 * `/v1/deployment` entry matches the rollup's own market account are kept.
 * `refresh()` (in `RollupTradingClient`) calls this again to rebuild
 * `reader` and the client.
 */
async function buildSession(
  wallet: WalletIdentity,
  deps: RollupSessionDeps,
): Promise<RollupSession> {
  const mainnet = Boolean(deps.overrides?.pins) || isMainnetBuild();
  const { signer, derivedSeeds } = ownerAccessOf(wallet, mainnet);
  const ownerKey = signer.publicKey;
  const ownerAddress = ownerKey.toBase58();
  if (wallet.address !== ownerAddress) {
    throw new Error("The wallet's signer is not for the address this session was asked to trade.");
  }
  const now = deps.now ?? Date.now;
  const fetchFn = deps.fetchFn ?? fetch;
  const described = await fetchDeployment(deps.simUrl, deps.overrides, fetchFn);
  const programId = trustedProgramId(deps.overrides);
  if (described.programId !== programId.toBase58()) {
    throw new Error(
      `the service describes program ${described.programId}, but this build trades on ${programId.toBase58()}`,
    );
  }

  const pinnedValidator = deps.overrides?.pins?.validator;
  if (pinnedValidator) {
    await assertRollupIdentity(described.rollupRpcUrl, pinnedValidator, fetchFn);
  }

  // A plain, unsigned connection, for reads that are genuinely public
  // (DESIGN.md section 2: "everyone" - here, only the Exchange account).
  const anonymous = connectionTo(described.rollupRpcUrl, described.rollupWsUrl);
  const readExchangeLayoutWord = () =>
    readLayoutWord(anonymous, programAddresses(programId).exchange);
  const storage = browserLocalStorage();
  const checkpoint = loadCheckpoint(storage, ownerAddress);
  const report = deps.onOrderKeys ?? (() => {});
  const seeds = deps.seeds ?? { load: loadOrderSeed, create: createOrderSeed };
  const signIn = (fresh: boolean): Promise<SignedIn> =>
    signedInReader(
      {
        rollupRpcUrl: described.rollupRpcUrl,
        owner: signer,
        storage,
        now,
        signIn: signInWithExpiry,
        connect: connectWithToken,
      },
      { fresh },
    ).catch((error: unknown) => {
      throw new SessionAuthError(error);
    });
  // Read again at each install: the program takes only the replacement of the
  // layout it runs now, which may have changed since the session was built.
  const installOn = async (reader: Connection, fresh: OrderKeyManager): Promise<void> => {
    const layout = layoutOfWord(await readExchangeLayoutWord());
    if (layout === "moving") throw new Error(MOVING_REASON);
    const next = layout === "next";
    return usesOwnerMessages(described)
      ? installOrderKeysSigned(reader, signer, fresh, programId, { next })
      : installOrderKeys(reader, signer, fresh, programId, next);
  };
  const orderKeysOn = async (reader: Connection): Promise<DeviceOrderKeys> =>
    derivedSeeds
      ? {
          keys: await derivedOrderKeys(
            reader,
            signer,
            derivedSeeds,
            programId,
            checkpoint,
            (fresh) => installOn(reader, fresh),
          ),
          held: true,
        }
      : deviceOrderKeys({
          ownerAddress,
          seeds,
          checkpoint,
          readView: (fresh) => readOwnerView(reader, ownerKey, fresh, programId),
          report,
        });

  // The query filter (deployment.rollupRpcUrl) serves both the anonymous
  // read above and the signed-in connection below, at the same address:
  // sign-in is a token appended to it, not a separate endpoint. On this
  // stack SENDING a transaction needs that same signed-in token too, not
  // only reading privately - confirmed by hand (an unsigned send answers
  // 401 "Missing token query param") - so `reader` is used as both the
  // `TraderClient`'s sending connection and its private reader, never the
  // plain `anonymous` one. A cached token the rollup no longer accepts is
  // dropped and signed for once more.
  let signedIn = await signIn(false);
  let device: DeviceOrderKeys;
  try {
    device = await orderKeysOn(signedIn.reader);
  } catch (error) {
    if (!signedIn.cached || !looksUnauthorized(error)) throw error;
    clearSignInToken(storage, ownerAddress);
    signedIn = await signIn(true);
    device = await orderKeysOn(signedIn.reader);
  }
  const { keys } = device;
  let held = device.held;
  const reader = signedIn.reader;
  if (held) report({ stage: "ready" });
  // A session that does not hold the account's keys keeps the checkpoint the
  // device saved earlier: its own keys are a fresh set that says nothing about
  // which indices were handed out before.
  const saveKeyCheckpoint = () => {
    if (held) saveCheckpoint(storage, ownerAddress, checkpointOf(keys));
  };
  // Saved now as well as after every confirmed call, so a checkpoint the
  // keys had moved beyond is replaced rather than searched past each time.
  saveKeyCheckpoint();
  const keysFromThisSeed = (view: Pick<View, "orderKeys">): boolean =>
    viewDerivesFromSeed(keys.seed, view, [keys.checkpoint, loadCheckpoint(storage, ownerAddress)]);

  const exchangeTokens = await readExchangeTokens(anonymous, programAddresses(programId).exchange);
  const pinnedMint = deps.overrides?.pins?.usdcMint;
  if (pinnedMint && exchangeTokens.collateral.mint.toBase58() !== pinnedMint) {
    throw new Error(
      `the exchange holds collateral in ${exchangeTokens.collateral.mint.toBase58()}, but this build trades only in ${pinnedMint}`,
    );
  }
  const exchangeMints = exchangeTokens.mints;
  const onNext = exchangeTokens.layout === "next";
  const nextRoot = onNext ? await readNextRoot(anonymous, programId) : null;
  const matching = await marketsMatchingChain(
    reader,
    programId,
    described,
    exchangeMints,
    onNext ? NEXT_LAUNCH_BASES : undefined,
  );
  const deployment: PublicDeployment = { ...described, markets: matching.markets };
  const nextCalls = nextRoot ? new NextLayoutCalls(programId, nextRoot.pages) : null;
  const readNextMarkets = async (pages: NextPages) =>
    nextMarketsFrom(matching.chains, await readNextMarketState(reader, programId, pages));
  const nextMarkets = nextRoot ? await readNextMarkets(nextRoot.pages) : null;
  for (const [marketId, market] of nextMarkets ?? []) {
    const limits = matching.limits.get(marketId);
    if (limits) {
      matching.limits.set(marketId, { ...limits, imBps: market.imBps, mmBps: market.mmBps });
    }
    matching.maintenanceMarginBps.set(marketId, market.mmBps);
  }

  // `push` defaults to on; this is the client every order actually goes
  // through, so `ready()` is awaited once here, right after sign-in - the
  // subscription is already live by the time the trader places a first
  // order, rather than that order itself paying for warming it up.
  const client = new TraderClient(
    reader,
    reader,
    ownerKey,
    keys,
    programId,
    nextCalls ? { instructions: nextCalls, computeUnits: NEXT_COMPUTE_UNITS } : undefined,
  );
  await client.ready();
  let rootReadAtMs = now();
  let rootRead: Promise<void> = Promise.resolve();
  const next: NextLayoutSession | undefined =
    nextRoot && nextCalls && nextMarkets
      ? {
          gates: nextRoot.gates,
          profitWaitSeconds: nextRoot.profitWaitSeconds,
          pages: nextRoot.pages,
          calls: nextCalls,
          markets: nextMarkets,
          readMarkets: () => readNextMarkets(next?.pages ?? nextRoot.pages),
          refresh: () => {
            if (now() - rootReadAtMs >= LAYOUT_FRESH_MS) {
              rootReadAtMs = now();
              rootRead = readNextRoot(anonymous, programId).then(
                (root) => {
                  if (next) takeNextRoot(next, root);
                },
                () => {},
              );
            }
            return rootRead;
          },
          readView: async () => {
            const account = await reader.getAccountInfo(programAddresses(programId).view(ownerKey));
            if (!account) throw new Error("the account's view is not readable here");
            return decodeNextView(account.data);
          },
        }
      : undefined;

  /**
   * Installs four keys at indices this device never handed out, with exactly
   * one owner signature. A session that did not hold the account's keys was
   * built with its manager at the saved checkpoint, so the manager's own next
   * index is already past everything this device signed with.
   */
  const moveKeysHere = async (onWait?: (secondsLeft: number) => void): Promise<void> => {
    await moveOrderKeysHere({
      keys,
      install: (replacement) => installOn(reader, replacement),
      readView: () => client.view(),
      waitMs: device.moveWaitMs,
      onWait,
      now,
      sleep: deps.sleep,
    });
    held = true;
    saveKeyCheckpoint();
  };

  return {
    owner: signer,
    orderKeyPublicKeys: orderKeyPublicKeys(keys),
    client,
    deployment,
    reader,
    tokenIndexBySymbol: tokenIndicesBySymbol(exchangeMints, deployment),
    collateralToken: exchangeTokens.collateral,
    gate: exchangeTokens.gate,
    next,
    // The package reads the next layout's word as not live, so there the
    // root record's own switch says whether exits exist, as last read.
    get triggersLive() {
      return next ? gateOpen(next.gates, NEXT_GATE.attachedExits) : exchangeTokens.layoutLive;
    },
    layout: watchLayout(readExchangeLayoutWord),
    maxPriceAgeSeconds: matching.maxPriceAgeSeconds,
    maintenanceMarginBps: matching.maintenanceMarginBps,
    limits: matching.limits,
    funding: matching.funding,
    makersListed: matching.makersListed,
    readMakersListed: async (marketId) => {
      const account = await reader.getAccountInfo(programAddresses(programId).market(marketId));
      if (!account) throw new Error("the market account could not be read");
      return isMakersListed(decodeMarketAccount(account.data).params.access);
    },
    tokenExpiresAtMs: signedIn.expiresAtMs,
    saveKeyCheckpoint,
    resyncKeys: (view) => keys.resync(view),
    holdsKeysOf: (view) => holdsKeysOf(keys, view),
    keysFromThisSeed,
    heldAtBuild: device.held,
    moveKeysHere,
    close: () => client.close(),
  };
}
