/**
 * The ONLY module that imports `@noirwire/orderbook`, with sdkNext.ts beside
 * it for the next exchange layout's calls and accounts. Everything else in
 * `src/lib/rollup` and `src/lib/trading` sees the plain types re-exported or
 * defined here, so a client package upgrade is an edit to this one file.
 * Mirrors the same discipline sim-noirwire's own `src/rollup/program.ts`
 * follows for the same package (see that repo's docs/DESIGN.md, "The rollup
 * venue"). Currently on 0.11.0: every order-key call names the market's
 * trigger book itself, read from the Exchange account, `setOrderKeys` and its
 * signed form take no market list, and a trader's seat is taken by its first
 * collateral deposit, so positions are read with `positionOn`.
 */
import "../bufferBigInt";
import { Connection, PublicKey, type Keypair, type TransactionInstruction } from "@solana/web3.js";
import { getAuthToken } from "@magicblock-labs/ephemeral-rollups-sdk";
import type { OwnerSigner } from "../wallet/ownerSigner";
import { sendOwnerSigned } from "./ownerSend";
import { scrubError } from "./redact";
import {
  ACCESS_ERROR as SDK_ACCESS_ERROR,
  Addresses,
  Instructions,
  MARKET_ACCESS,
  MARKET_KIND,
  MAX_SKIPS,
  OrderInvalid as SdkOrderInvalid,
  OrderKeyManager,
  ORDER_TYPE,
  REUSE_COOLDOWN_MS,
  OutcomeUnknown as SdkOutcomeUnknown,
  OWNER_TRANSACTION_ERROR,
  PROGRAM_ID,
  RESULT_STATUS,
  ROLE,
  SIDE,
  TRIGGER_KIND,
  TraderClient as SdkTraderClient,
  TransactionFailed as SdkTransactionFailed,
  WithdrawalUnknown as SdkWithdrawalUnknown,
  clockOf as sdkClockOf,
  decodeExchange,
  decodeMarket,
  deriveOrderKey as sdkDeriveOrderKey,
  parseOrderKeyCheckpoint,
  positionOn as sdkPositionOn,
  ownerActionMessage as sdkOwnerActionMessage,
  ownerExpiry as sdkOwnerExpiry,
  randomSecret,
  receipt as sdkReceipt,
  replaceKeysSignedTransaction,
  verifyOwnerSignature as sdkVerifyOwnerSignature,
  websocketUrl,
  type CustodyToken,
  type OrderKeyCheckpoint,
  type OrderKeyCall,
  type OrderKeyOptions,
  type OrderResult,
  type OwnerMessageForm,
  type Placed,
  type Settled,
  type SignMessage,
  type Timing,
  type TriggerState,
  type TriggerStatus,
  type View,
  type WithdrawalUndetermined,
  type Withdrawn,
} from "@noirwire/orderbook";

import { isKeysRecovering, RECOVERING_AUTO_WAIT_MS } from "./recovering";
import { NextAccountCalls } from "./sdkNext";

export type {
  OrderKeyCall,
  TriggerState,
  TriggerStatus,
  CustodyToken,
  View,
  OrderResult,
  OwnerMessageForm,
  Placed,
  Settled,
  SignMessage,
  Timing,
  OrderKeyCheckpoint,
  OrderKeyManager,
  WithdrawalUndetermined,
  Withdrawn,
};
export { randomSecret, parseOrderKeyCheckpoint, REUSE_COOLDOWN_MS, MAX_SKIPS };
export { isKeysRecovering } from "./recovering";
/** The program's owner-action errors as a failed transaction reports them (6151 to 6154). */
export const OWNER_ERROR_CODE = OWNER_TRANSACTION_ERROR;
export const WithdrawalUnknown = SdkWithdrawalUnknown;
export const ACCESS_ERROR = SDK_ACCESS_ERROR;
export const OrderInvalid = SdkOrderInvalid;
export const TransactionFailed = SdkTransactionFailed;
export const OutcomeUnknown = SdkOutcomeUnknown;
/** `keys.take()`'s own message when every one of the four order-key slots is already lent out. Not a typed error in the package; matched on its exact text. */
export const ALL_KEYS_BUSY_MESSAGE = "every order key is in use";
/** `TraderClient.view()`'s own message (0.6.0) when the view account does not exist (the account is not opened yet). Matched on its exact text. */
export const VIEW_NOT_READABLE_MESSAGE =
  "the view is not readable by this connection: read through a private connection signed in as the owner";
export const isViewNotReadable = (error: unknown): boolean =>
  error instanceof Error && error.message === VIEW_NOT_READABLE_MESSAGE;
/** `OrderKeyManager.fromView`'s own message when the view holds keys this seed never derived. Matched on its exact text. */
export const KEYS_NOT_FROM_SEED_MESSAGE = "the view's order keys do not all derive from this seed";
/** Whether `error` is the SDK's "keys not from this seed" answer, as opposed to any other failure. */
export const isKeysNotFromSeed = (error: unknown): boolean =>
  error instanceof Error && error.message === KEYS_NOT_FROM_SEED_MESSAGE;
/** The program id this package release was built for. */
export const PACKAGE_PROGRAM_ID = PROGRAM_ID;
export const MARKET_KIND_CODE = MARKET_KIND;

export function programAddresses(programId: PublicKey): Addresses {
  return new Addresses(programId);
}

/** The layout facts an owner's account calls are built for: none on the current layout. */
export interface NextAccountLayout {
  /** The exchange waits out profit, so a collateral deposit names the seat's principal. */
  principal: boolean;
}

/**
 * The builder of an owner's account calls (open, replace order keys, deposit):
 * the next layout's forms when `next` is given, the current layout's otherwise.
 */
export function programInstructions(programId: PublicKey, next?: NextAccountLayout): Instructions {
  return next ? new NextAccountCalls(programId, next.principal) : new Instructions(programId);
}

/** The builder of an owner's open and key replacement, the next layout's forms when `onNext`; neither names the principal. */
export function ownerCallsOn(programId: PublicKey, onNext: boolean): Instructions {
  return programInstructions(programId, onNext ? { principal: false } : undefined);
}

export function decodeMarketAccount(data: Uint8Array) {
  return decodeMarket(data);
}

/**
 * Replaces the four order keys a view holds, signed by the owner through the
 * signer port and sent only when the signed transaction is the one built
 * here: the one way back for an account whose keys this device cannot use.
 * `onNext` builds the next layout's call, the only one the program takes there.
 */
export async function installOrderKeys(
  connection: Connection,
  owner: OwnerSigner,
  keys: OrderKeyManager,
  programId: PublicKey,
  onNext = false,
): Promise<void> {
  const instruction = ownerCallsOn(programId, onNext).setOrderKeys(
    owner.publicKey,
    keys.publicKeys,
  );
  await sendOwnerSigned(connection, [instruction], owner);
}

/** The text an owner action asks the wallet to sign (open or replace), exactly as the program rebuilds it. */
export function ownerActionText(
  action: "open" | "replace",
  programId: PublicKey,
  owner: PublicKey,
  keys: PublicKey[],
  expiresAt: bigint,
  nonce?: number,
): Uint8Array {
  return sdkOwnerActionMessage(action, programId, owner, keys, expiresAt, nonce);
}

/** The expiry for an owner action signed now: 100 seconds past the rollup's clock reading, never past the program's limit. */
export function ownerActionExpiry(rollupClockSeconds: number): bigint {
  return sdkOwnerExpiry(rollupClockSeconds);
}

/** Which form of `message` the owner signed (raw, off-chain envelope or the specification's header naming `programId`), or null when `signature` is none of them. */
export function ownerSignatureForm(
  message: Uint8Array,
  signature: Uint8Array,
  owner: PublicKey,
  programId: PublicKey,
): OwnerMessageForm | null {
  return sdkVerifyOwnerSignature(message, signature, owner, programId);
}

/** The rollup's clock in unix seconds, as `connection` serves it. */
export function rollupClockSeconds(connection: Connection): Promise<number> {
  return sdkClockOf(connection);
}

/**
 * The whole `set_order_keys_signed` transaction for an owner's signature over
 * the replace message: the proof first, then the replacement, in the next
 * layout's form when `onNext`. The owner does not sign it, so `feePayer` alone
 * pays and signs.
 */
export function signedKeyReplacement(
  connection: Connection,
  programId: PublicKey,
  feePayer: Keypair,
  replacement: {
    owner: PublicKey;
    orderKeys: PublicKey[];
    nonce: number;
    expiresAt: bigint;
    signature: Uint8Array;
    form: OwnerMessageForm;
  },
  onNext = false,
): Promise<{ raw: Uint8Array; signature: string }> {
  return replaceKeysSignedTransaction(
    connection,
    ownerCallsOn(programId, onNext),
    feePayer,
    replacement,
  );
}

const UNSUPPORTED_MEDIA_TYPE = 415;
let plainTextBodiesAccepted = true;

/**
 * The hosted rollup endpoint answers a CORS preflight without
 * `Access-Control-Max-Age`, so a browser repeats the preflight for any JSON
 * request made more than five seconds after the last one: a second round
 * trip in front of nearly every order. A `text/plain` body with no custom
 * header needs no preflight, and the endpoint parses it as JSON all the
 * same. An endpoint that insists on `application/json` answers 415 once and
 * gets the original headers from then on.
 */
const preflightFreeFetch: typeof fetch = async (input, init) => {
  try {
    if (plainTextBodiesAccepted) {
      const response = await fetch(input, { ...init, headers: { "content-type": "text/plain" } });
      if (response.status !== UNSUPPORTED_MEDIA_TYPE) return response;
      plainTextBodiesAccepted = false;
    }
    return await fetch(input, init);
  } catch (error) {
    // The connection's URL carries the sign-in token; a failed request must not repeat it.
    throw scrubError(error);
  }
};

export function connectionTo(rpcUrl: string, wsUrl: string): Connection {
  return new Connection(rpcUrl, {
    commitment: "confirmed",
    wsEndpoint: wsUrl,
    fetch: preflightFreeFetch,
  });
}

const MILLISECOND_EPOCH = 1e12;

/**
 * Signs in to the private endpoint: `signMessage` signs the endpoint's
 * challenge, and the token comes back with the time it lapses (the endpoint's
 * own `expiresAt`, in milliseconds, or seconds from an endpoint that sends
 * those).
 */
export async function signInWithExpiry(
  privateUrl: string,
  reader: PublicKey,
  signMessage: SignMessage,
): Promise<{ token: string; expiresAtMs: number }> {
  const { token, expiresAt } = await getAuthToken(privateUrl, reader, signMessage);
  return { token, expiresAtMs: expiresAt < MILLISECOND_EPOCH ? expiresAt * 1000 : expiresAt };
}

/** A connection to the private endpoint that reads as the owner `token` was signed for. */
export function connectWithToken(privateUrl: string, token: string): Connection {
  return connectionTo(`${privateUrl}?token=${token}`, `${websocketUrl(privateUrl)}?token=${token}`);
}

export function freshOrderKeys(seed: Uint8Array): OrderKeyManager {
  return OrderKeyManager.fresh(seed);
}

/**
 * Picks up from a saved checkpoint (a handful of keys derived, rather than
 * searching the whole space from index 0) when one exists; falls back to
 * the slower `fromView` search otherwise: first visit on this device, a
 * checkpoint that did not survive, or one `restore` cannot use (further
 * behind than its window, after trading from another device, or holding
 * indices that are not indices). Throws only when the view's keys do not
 * derive from `seed` within `searchLimit` indices (the package's own
 * default, 100,000, when omitted). A manager built by the search holds every
 * other index cooling for one cooldown, so it grows the pool meanwhile.
 * `options.nowMs` replaces the clock, for tests.
 */
export function orderKeysFromCheckpoint(
  seed: Uint8Array,
  view: Pick<View, "orderKeys">,
  checkpoint: OrderKeyCheckpoint | null,
  searchLimit?: number,
  options?: OrderKeyOptions,
): OrderKeyManager {
  if (checkpoint) {
    try {
      return OrderKeyManager.restore(seed, view, checkpoint, undefined, options);
    } catch {
      // Out of the checkpoint's reach: the full search below finds them.
    }
  }
  return OrderKeyManager.fromView(seed, view, searchLimit, options);
}

/** How many order keys a manager holds at once, and so how many replacement keys can be out at once. */
export const ORDER_KEY_SLOTS = 4;

/**
 * Four keys at consecutive derivation indices from `firstIndex`, as a manager
 * whose next index follows them. Pass an index no key was ever handed out at,
 * so the set never contains a key an earlier instruction was signed with.
 */
export function orderKeysFromIndex(seed: Uint8Array, firstIndex: number): OrderKeyManager {
  const indices = Array.from({ length: ORDER_KEY_SLOTS }, (_, slot) => firstIndex + slot);
  return OrderKeyManager.restore(
    seed,
    { orderKeys: indices.map((index) => orderKeyAt(seed, index)) },
    { indices, nextIndex: firstIndex },
  );
}

/** Whether every key `view` holds derives from `seed` within `searchLimit` indices. */
export function viewKeysDeriveFrom(
  seed: Uint8Array,
  view: Pick<View, "orderKeys">,
  searchLimit: number,
): boolean {
  try {
    OrderKeyManager.fromView(seed, view, searchLimit);
    return true;
  } catch {
    return false;
  }
}

/** The public key of the order key at `index` of `seed`'s derivation. */
export function orderKeyAt(seed: Uint8Array, index: number): PublicKey {
  return sdkDeriveOrderKey(seed, index).publicKey;
}

export function checkpointOf(keys: OrderKeyManager): OrderKeyCheckpoint {
  return keys.checkpoint;
}

export function orderKeyPublicKeys(keys: OrderKeyManager): string[] {
  return keys.publicKeys.map((key) => key.toBase58());
}

type KeyedPath = (
  kind: number,
  marketId: number,
  build: (call: OrderKeyCall) => TransactionInstruction,
  extend: boolean,
  expirySeconds?: number,
) => Promise<OrderResult & Timing>;

type KeyedBuild = (...call: unknown[]) => TransactionInstruction[];
type KeyedSend = (
  kind: unknown,
  expirySeconds: unknown,
  waits: unknown,
  build: KeyedBuild,
  now?: unknown,
) => unknown;

/**
 * Makes every order-key transaction `client` builds open with `before()`.
 * The package's client gives an order no way to ask for compute, so this
 * reaches the one place it builds every keyed transaction. False when this
 * package release has no such place, and then nothing is changed.
 */
export function openKeyedCallsWith(
  client: object,
  before: () => TransactionInstruction[],
): boolean {
  const target = client as { keyedCall?: KeyedSend };
  const send = target.keyedCall;
  if (typeof send !== "function") return false;
  target.keyedCall = (kind, expirySeconds, waits, build, now) =>
    send.call(
      client,
      kind,
      expirySeconds,
      waits,
      (...call: unknown[]) => [...before(), ...build(...call)],
      now,
    );
  return true;
}

export class TraderClient {
  private readonly inner: SdkTraderClient;
  private readonly keys: OrderKeyManager;

  constructor(
    connection: Connection,
    reader: Connection,
    owner: PublicKey,
    keys: OrderKeyManager,
    programId: PublicKey,
    options: {
      push?: boolean;
      instructions?: Instructions;
      /** Instructions every order-key transaction opens with, such as a compute request. */
      before?: () => TransactionInstruction[];
    } = {},
  ) {
    const { before, ...sdkOptions } = options;
    this.keys = keys;
    this.inner = new SdkTraderClient(connection, reader, owner, keys, programId, sdkOptions);
    if (before && !openKeyedCallsWith(this.inner, before)) {
      throw new Error(
        "This package release gives orders no way to ask for compute, so they could run out of it. Nothing was sent.",
      );
    }
  }

  /**
   * One order-key call the package's client has no method for (the next
   * layout's margin calls), sent and confirmed through the client's own keyed
   * path, which waits for a result of `kind`. Null when this package release
   * does not have that path, so nothing is sent.
   */
  keyedCall(
    kind: number,
    marketId: number,
    build: (call: OrderKeyCall) => TransactionInstruction,
    expirySeconds?: number,
  ): Promise<OrderResult & Timing> | null {
    const keyed = (this.inner as unknown as { keyed?: KeyedPath }).keyed;
    if (typeof keyed !== "function") return null;
    return this.afterRecovery(() =>
      keyed.call(this.inner, kind, marketId, build, false, expirySeconds),
    );
  }

  /**
   * Runs a keyed call. A manager that is still recovering throws
   * `OrderKeysRecovering` from `take()` before anything is signed or sent, so
   * a short remaining wait is sat out and the call made again, once. A longer
   * one is rethrown for the caller to show (see `keysRecoveringText`), and the
   * trader's next press goes through when it has passed.
   */
  private async afterRecovery<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (!isKeysRecovering(error) || error.readyAtMs - Date.now() > RECOVERING_AUTO_WAIT_MS) {
        throw error;
      }
      await this.keys.waitUntilReady();
      return call();
    }
  }

  /**
   * Resolves once the client needs nothing but a send for its next call: a
   * blockhash, the rollup's clock, and (when `push` is on, the default) a
   * live result subscription are all in hand. Call once after sign-in, not
   * per order - a call already warm costs the order itself one request.
   */
  ready(): Promise<void> {
    return this.inner.ready();
  }

  /** Ends the background subscription and refreshes. A later call starts them again. */
  close(): void {
    this.inner.close();
  }

  view(): Promise<View> {
    return this.inner.view();
  }

  subscribeView(onChange: (view: View) => void): () => Promise<void> {
    return this.inner.subscribeView(onChange);
  }

  /** May throw `OrderInvalid` (refused before signing) or `TransactionFailed` (landed and failed). */
  async placeOrder(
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
    options: { expirySeconds?: number; pushWaitMs?: number } = {},
  ): Promise<Placed> {
    return this.afterRecovery(() => this.inner.placeOrder(marketId, order, options));
  }

  /** May throw `OutcomeUnknown` (carries `settled`) instead of returning, once the device gives up waiting before the outcome is certain. */
  cancelOrder(
    marketId: number,
    orderSeq: bigint,
    expirySeconds?: number,
  ): Promise<OrderResult & Timing> {
    return this.afterRecovery(() => this.inner.cancelOrder(marketId, orderSeq, expirySeconds));
  }

  /** May throw `OutcomeUnknown`; see `cancelOrder`. */
  cancelAll(marketId: number, expirySeconds?: number): Promise<OrderResult & Timing> {
    return this.afterRecovery(() => this.inner.cancelAll(marketId, undefined, expirySeconds));
  }

  /**
   * Sets or replaces one take profit or stop loss. A refusal that depends on
   * the position comes back as a refused result, not a thrown error. May
   * throw `OutcomeUnknown`; see `cancelOrder`.
   */
  setTrigger(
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
  ): Promise<OrderResult & Timing & { secret: Uint8Array }> {
    return this.afterRecovery(() => this.inner.setTrigger(marketId, trigger, expirySeconds));
  }

  /** Removes the take profit or stop loss `kind` names. May throw `OutcomeUnknown`; see `cancelOrder`. */
  cancelTrigger(
    marketId: number,
    kind: number,
    expirySeconds?: number,
  ): Promise<OrderResult & Timing> {
    return this.afterRecovery(() => this.inner.cancelTrigger(marketId, kind, expirySeconds));
  }

  /** May throw `OutcomeUnknown`; see `cancelOrder`. */
  syncView(marketId: number, expirySeconds?: number): Promise<OrderResult & Timing> {
    return this.afterRecovery(() => this.inner.syncView(marketId, expirySeconds));
  }

  /**
   * Whether the view holds a seat right now: a `sync_view`, which repairs the
   * view either way, read back. The view's own record of a seat proves nothing,
   * because the release sweep may have given the seat back. May throw
   * `OutcomeUnknown`; see `cancelOrder`.
   */
  async confirmSeat(expirySeconds?: number): Promise<{ seated: boolean; view: View }> {
    return this.afterRecovery(() => this.inner.confirmSeat(expirySeconds));
  }

  /** May throw `OutcomeUnknown`; see `cancelOrder`. */
  transferBetweenBalances(
    toCollateral: boolean,
    spotToken: number,
    amount: bigint,
    expirySeconds?: number,
  ): Promise<OrderResult & Timing> {
    return this.afterRecovery(() =>
      this.inner.transferBetweenBalances(toCollateral, spotToken, amount, expirySeconds),
    );
  }

  /**
   * Withdraws collateral to the owner's own token account, signed by a live
   * order key. May throw `TransactionFailed` (refused, key still live) or
   * `WithdrawalUnknown` (sent, not seen; its `settled` says what became of it).
   */
  withdrawByKey(token: CustodyToken, amount: bigint, expirySeconds?: number): Promise<Withdrawn> {
    return this.afterRecovery(() =>
      this.inner.withdrawByKey(token, { collateral: true }, amount, expirySeconds),
    );
  }
}

/** The program's numeric codes this module's callers need, named for what they mean here. */
export const SIDE_CODE = { buy: SIDE.bid, sell: SIDE.ask } as const;
export const ORDER_TYPE_CODE = {
  market: ORDER_TYPE.market,
  limit: ORDER_TYPE.limit,
  immediateOrCancel: ORDER_TYPE.immediateOrCancel,
} as const;

/** Whether a market's `params.access` has the maker list switched on: only listed seats may rest orders. */
export const isMakersListed = (access: number): boolean =>
  (access & MARKET_ACCESS.makersListed) !== 0;
export const RESULT_STATUS_CODE = RESULT_STATUS;
export const TRIGGER_KIND_CODE = {
  takeProfit: TRIGGER_KIND.takeProfit,
  stopLoss: TRIGGER_KIND.stopLoss,
} as const;

export function decodeExchangeAccount(data: Uint8Array) {
  return decodeExchange(data);
}

/** What the seat holds on a perpetual market: flat with no orders when no slot is tagged with it. */
export const positionOn = sdkPositionOn;

/** The maker/taker receipt for one of this browser's own order secrets at a given fill. */
export function fillReceipt(
  secret: Uint8Array,
  fillSeq: bigint,
  role: "maker" | "taker",
): Uint8Array {
  return sdkReceipt(secret, fillSeq, role === "maker" ? ROLE.maker : ROLE.taker);
}
