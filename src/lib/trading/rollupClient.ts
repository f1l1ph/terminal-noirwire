import { PublicKey, type Connection } from "@solana/web3.js";
import { browserLocalStorage, bytesToHex, type KeyValueStore } from "../wallet/index";
import { signChecked, SignedTransactionRefused } from "../rollup/ownerSend";
import {
  isExpectedOpen,
  isExpectedOpenWindow,
  prepareOpen,
  prepareOpenMessage,
  submitOpen,
  submitOpenMessage,
  type OpenRefusal,
} from "../rollup/openClient";
import { messageDeclined, OwnerActionRefused, signOwnerAction } from "../rollup/ownerMessages";
import { isWalletDecline } from "../wallet/declined";
import { failureReasonOf } from "../failureReason";
import { userMessage } from "../userMessage";
import { orderSeedPersisted } from "../rollup/orderSeedStore";
import { cancelsStops, type OrderKeyStatus } from "../rollup/orderKeySetup";
import { redactToken, scrubError } from "../rollup/redact";
import { clearSignInToken, TOKEN_REFRESH_MARGIN_MS } from "../rollup/signInToken";
import {
  fetchDeployment,
  forgetDeployment,
  quoteSymbolOf,
  usesOwnerMessages,
  type DeploymentOverrides,
  type PublicDeployment,
} from "../rollup/deployment";
import { openAndFund } from "../rollup/fundingClient";
import { WALLET_BALANCE_ELSEWHERE, walletBalanceElsewhere } from "../rollup/walletBalance";
import {
  cancelErrorToResult,
  cancelToResult,
  KEYS_AWAY_REASON,
  KEYS_IN_USE_ELSEWHERE_REASON,
  KEYS_REBUILD_FAILED_REASON,
  notPlaced,
  placedToResult,
  placeUnknownToResult,
  POSITION_ALREADY_REDUCED_REASON,
  refusalNumberOf,
  resultRefusalNumber,
  thrownToResult,
  transferErrorToResult,
} from "../rollup/outcome";
import {
  describeMarginRefusal,
  describeProgramError,
  describeTransferRefusal,
  PROGRAM_ERROR,
} from "../rollup/refusals";
import {
  LAYOUT_CHANGED_REASON,
  layoutOfSession,
  MOVING_REASON,
  type ExchangeLayout,
} from "../rollup/layout";
import {
  TRIGGERS_NOT_LIVE_REASON,
  TRIGGERS_PERPS_ONLY_REASON,
  triggerErrorToResult,
  triggerStatusesFrom,
  triggerToResult,
} from "../rollup/triggerOutcome";
import { pinnedBaseDecimals } from "../rollup/markets";
import type { NextMarket } from "../rollup/nextMarkets";
import { NEXT_PROGRAM_ERROR } from "../rollup/nextRefusals";
import {
  carriedSpecsOf,
  exitHandleFrom,
  exitSpecOf,
  exitsThatFit,
  gateOpen,
  NEXT_GATE,
  NEXT_RESULT_KIND,
  type ListedExitFacts,
  type NextExit,
  type NextViewRead,
} from "../rollup/sdkNext";
import { splitExitRows, type SplitExits } from "./exitList";
import {
  chainMarketsOf,
  heldIsolated,
  listedExitOf,
  nextAccountFigures,
  type NextAccountRead,
} from "./nextLayoutState";
import {
  EXIT_COVERS_NO_LOT,
  exitsOutcomeOf,
  type CarriedExitResult,
  type OrderExit,
} from "./orderExits";
import {
  loadHolds,
  markAccountOpened,
  removeHold,
  saveHold,
  wasAccountOpened,
  type UnknownHold,
} from "../rollup/accountMemory";
import {
  pinExitSecrets,
  releaseGoneExits,
  trackExitSecrets,
  trackSecret,
  unpinTriggerSecrets,
  untrackSecret,
} from "../rollup/secretStore";
import type { QuestQueue } from "../quests/queue";
import { sharedQuestQueue } from "../quests/shared";
import {
  buildRealSession,
  looksUnauthorized,
  retriesSignIn,
  SessionAuthError,
  trustedProgramId,
  type RollupSession,
  type RollupSessionDeps,
  type TraderClientLike,
} from "../rollup/session";
import {
  connectionTo,
  ORDER_TYPE_CODE,
  OutcomeUnknown,
  ownerActionText,
  positionOn,
  programAddresses,
  SIDE_CODE,
  TRIGGER_KIND_CODE,
  randomSecret,
  rollupClockSeconds,
  TransactionFailed,
  isViewNotReadable,
  VIEW_NOT_READABLE_MESSAGE,
  WithdrawalUnknown,
  type OrderResult,
  type Placed,
  type Timing,
  type TriggerStatus,
  type View,
} from "../rollup/sdk";
import {
  amountToQuoteAtoms,
  chainAtomsToPrice,
  lotsToSize,
  marketUnitsFromChain,
  type MarketUnits,
  priceToChainAtoms,
  quoteAtomsToAmount,
  sizeToLots,
} from "../rollup/units";
import { decimalPlaces, priceDecimalsOf } from "../market-data/precision";
import { isStale, STALE_MARK_MS } from "../market-data/selectors";
import { summarizeMargin, type PerpExposure } from "./accountMargin";
import { reduceOnlyLots } from "./closeSize";
import { wireOrderType } from "./orderType";
import { priceOutsideBand } from "./validation";
import type {
  AccountReadOutcome,
  AccountStatus,
  Balance,
  CancelResult,
  ChainMarkets,
  FilledExit,
  FundOutcome,
  KeyWithdrawal,
  ListedExits,
  MarketSettingsLookup,
  NewOrderInput,
  OpenAccountOutcome,
  MarginCallResult,
  MarketLimits,
  OpenOrder,
  OrderKeyState,
  OwnerAuth,
  PlaceOrderResult,
  Position,
  PrivacyCheck,
  SpotAssets,
  TraderState,
  TradingClient,
  TransferResult,
  TriggerKind,
  TriggerRequest,
  TriggerResult,
  TriggerStatuses,
  WalletIdentity,
} from "./types";
import { abs } from "./decimal";
import { settledTrigger, TRIGGER_NAME, type SettledTrigger } from "./triggers";
import { OrderOutcomeUnknownError } from "./unknownOutcome";
import {
  NotDispatched,
  hookKeyedWithdrawals,
  type DispatchCount,
} from "../transfer/keyedWithdrawal";

/**
 * One unsigned read, with a real three-way outcome: a thrown request
 * (transport/RPC error) is `checkFailed`, never collapsed into the same
 * "empty" result a genuine no-data response produces. Swallowing the error
 * with `.catch(() => null)` would make a failed read indistinguishable from
 * a passing one.
 */
async function readAccountUnsigned(
  connection: Connection,
  address: PublicKey,
): Promise<AccountReadOutcome> {
  try {
    const account = await connection.getAccountInfo(address);
    return account === null ? { kind: "notReturned" } : { kind: "returned" };
  } catch (error) {
    return {
      kind: "checkFailed",
      reason: error instanceof Error ? error.message : "The unsigned read did not complete.",
    };
  }
}

/**
 * The rollup's sign-in token lasts 30 days (the endpoint's own `expiresAt`,
 * read by hand on devnet) and is kept per owner on this device. A session is
 * rebuilt, and the owner asked to sign in again, only when its token is
 * about to lapse or the rollup stops accepting it.
 */
const GRANT_SYNC_ATTEMPTS = 8;
const GRANT_SYNC_GAP_MS = 1_500;
const GOOD_FOR_SECONDS: Record<"1m" | "1h", bigint> = { "1m": 60n, "1h": 3_600n };
/** How long a reading of the rollup's clock is trusted before it is read again. */
const CLOCK_FRESH_FOR_MS = 300_000;
/**
 * Passed explicitly on every keyed call (place/cancel/transfer/sync) so this
 * client can compute `PendingSettlement.expiresAtMs` itself from the same
 * value and the same wall clock the package uses internally (`Date.now()`),
 * rather than mirroring the package's own default (also 5s) and risking it
 * drifting out of sync with a future release.
 */
const DEFAULT_EXPIRY_SECONDS = 5;
/**
 * How long a live subscription is trusted to deliver an order's result
 * before the view is read as well. The package's own 500 ms starts a read
 * that a slower result then has to wait behind: the client does not look at
 * a pushed result while a read is in flight, a full round trip on devnet.
 */
const RESULT_PUSH_WAIT_MS = 1_500;
/** How many exits seen to fill an account keeps to show; the oldest goes first. */
const KEPT_EXIT_FILLS = 10;

/** What a market's last list of exits was read against. */
interface ExitWatch {
  /** The position's size in lots when the list was read; null before any view showed it. */
  baseAtList: bigint | null;
  /** This page changed the exits or sent an order there since. */
  changedHere: boolean;
  /** Exits the list before held and this one did not, until the position is seen to shrink. */
  gone?: { exits: ListedExitFacts[]; baseBefore: bigint; heldAtMs: number };
}

/** Returned when the session picked for a send carries chain limits the reviewed order no longer meets. */
const SETTINGS_CHANGED_RESULT = notPlaced("The market settings changed. Review the order again.");
/** Shown when the package gave up before it sent anything: no hold, the form is free to try again. */
const NOT_SENT_REASON = "Nothing was sent. The order could not be prepared just now. Try again.";
const EXITS_NOT_CARRIED_REASON =
  "An order cannot carry a take profit or stop loss here yet. Nothing was sent. Place the order, then set them on the position.";
const EXIT_STEP_REASON =
  "A take profit or stop loss price or size is not a whole step of this market. Nothing was sent.";
const EXIT_REFUSED_REASON = "The exchange refused it.";
const EXIT_SHARES_REASON =
  "Your take profits together close more than this order. Nothing was sent. Lower their amounts so they close at most all of it.";
const MARGIN_NOT_HERE_REASON = "Margin modes are not available here yet. Nothing was changed.";
const MARGIN_REFUSED_REASON = "The exchange refused this. Nothing was changed.";
const MARGIN_AMOUNT_REASON = "Enter an amount above zero. Nothing was changed.";
const MARGIN_UNCERTAIN_REASON =
  "Checking with the exchange whether this went through. Do not send it again yet.";
const DEBT_CHANGED_REASON = "The debt changed since it was shown, so nothing was sent.";
const DEBT_UNREAD_REASON = "The debt could not be checked, so nothing was sent. Try again.";
const EXITS_UNREAD_REASON =
  "Your take profit and stop loss could not be read from the exchange just now. Nothing was changed. Try again.";
/** An edit set its new exit, but another of its kind is still held: the exchange keeps both until one is removed. */
export const earlierExitKept = (kind: TriggerKind) => {
  const name = TRIGGER_NAME[kind].toLowerCase();
  return `The new ${name} is set, but the earlier ${name} could not be removed and may still close the position at its old price. Open Edit TP/SL, remove the ${name} and save, then set it again.`;
};
const OPEN_MODE_CHANGED_REASON =
  "Opening accounts changed while this page was open. Reload the page and try again.";
const OPEN_MODE_RETRY_REASON =
  "Opening accounts changed while this page was open. Nothing was opened. Try again.";
const BAD_REQUEST = 400;

export interface RollupTradingClientOptions {
  simUrl: string;
  /** Overrides for `/v1/deployment`'s URLs/program id - a container or a hosted deployment reaching the network at an address the browser cannot. */
  overrides?: DeploymentOverrides;
  marketSettingsLookup: MarketSettingsLookup;
  storage?: KeyValueStore;
  quests?: QuestQueue;
  fetchFn?: typeof fetch;
  now?: () => number;
  /** Reads Solana from this build's own endpoint, never the service's. A mainnet client opens no account without it. */
  solana?: Pick<Connection, "getAccountInfo">;
  /** Testability seam: a fake session (and so a fake of the package's client) for unit tests. Builds a real one by default. */
  buildSession?: (wallet: WalletIdentity, deps: RollupSessionDeps) => Promise<RollupSession>;
}

/** This terminal's string market id, bound against `/v1/deployment`'s numeric one. */
interface MarketBinding {
  marketId: string;
  numericId: number;
  units: MarketUnits;
  /** The decimals of the on-chain lot, the one signed orders are sized in. */
  sizeDecimals: number;
  priceDecimals: number;
  isPerp: boolean;
  quoteTokenSymbol: string;
}

/** What reading the view after a NotOrderKey refusal found: this client's keys back in step, another device's keys, this device's keys further along than the session reaches, or no answer. */
type KeyResync = "resynced" | "moved" | "behind" | "unreadable";

/**
 * A session whose keys are not the view's: `elsewhere` when it never held
 * them, `moved` when another device took them while it was live. `keys` is
 * the view's key set (joined base58) the decision was made on, so an
 * unchanged foreign key set is not searched again on the next push.
 */
interface AwayState {
  stage: "elsewhere" | "moved";
  keys: string;
}

/** What a view found out about its session: shown as it is, dropped (the session is away), or in doubt and to be checked against a fresh read. */
type Screened = "show" | "drop" | "suspect";

/** Thrown by a read that needs this device's keys while the session is away. */
class KeysAwayError extends Error {
  constructor() {
    super(KEYS_AWAY_REASON);
    this.name = "KeysAwayError";
  }
}

const keySetOf = (view: Pick<View, "orderKeys">): string =>
  view.orderKeys.map((key) => key.toBase58()).join(",");

/** An order that was not placed, with its reason; what the attempt carried (its tag, say) is kept. */
const orderRefusedWith = (reason: string, attempted?: PlaceOrderResult): PlaceOrderResult =>
  attempted ? { ...attempted, reason } : notPlaced(reason);

/** A cancel that did not go through, with its reason; what the attempt carried is kept. */
const cancelRefusedWith = (reason: string, attempted?: CancelResult): CancelResult => ({
  ...(attempted ?? { cancelled: 0 }),
  reason,
});

/** The session's trigger send, bound to its client; throws the ordinary reason when the session has none. */
function triggerSenderOf<K extends "setTrigger" | "cancelTrigger">(
  live: RollupSession,
  name: K,
): NonNullable<TraderClientLike[K]> {
  const method = live.client[name];
  if (!method) throw new Error(TRIGGERS_NOT_LIVE_REASON);
  return method.bind(live.client) as NonNullable<TraderClientLike[K]>;
}

/** Runs one key-signed call in a keyed path, recovering from a refusal of the key, and says which session it ended on. */
type KeyedSend<T> = (
  run: (live: RollupSession) => Promise<KeyedAttempt<T>>,
) => Promise<KeyedAttempt<T> & { session: RollupSession }>;

/** One keyed call's result with the program's refusal number when the call was refused, so a refusal that ran nothing can be told from the rest. */
interface KeyedAttempt<T> {
  value: T;
  refusal: number | null;
}

interface RestingRead {
  orders: OpenOrder[];
  bidLots: bigint;
  askLots: bigint;
}

type StateListener = (state: TraderState) => void;

interface OpenSession {
  session: Promise<RollupSession>;
  /** The signer the session was built for; a wallet that comes back with another is not served by this session. */
  signer: WalletIdentity["signer"];
  stopWatching: Promise<() => void>;
  /** The session once it is built; set before its view is watched, so a pushed view always finds it. */
  built?: RollupSession;
  /** The build has finished, one way or the other. */
  settled: boolean;
  /** The wallet was closed while this was still being built: close it as soon as it lands. */
  closeWhenSettled: boolean;
}

function closeSession({ session, stopWatching }: OpenSession): void {
  void stopWatching.then((stop) => stop()).catch(() => {});
  void session.then((built) => built.close()).catch(() => {});
}

/**
 * A deployment that answered "no faucet" once is remembered in this browser,
 * keyed by the program and its Exchange account, so a reload neither offers
 * test funds again nor spends another request against the network's daily
 * funding limit asking for them.
 */
function noFaucetKey(programId: PublicKey): string {
  return `noirwire-terminal-no-faucet:${programId.toBase58()}:${programAddresses(programId).exchange.toBase58()}`;
}

function readFlag(storage: KeyValueStore, key: string): boolean {
  try {
    return storage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function writeFlag(storage: KeyValueStore, key: string): void {
  try {
    storage.setItem(key, "1");
  } catch {
    // Best effort: without storage the next reload asks the service once more.
  }
}

/**
 * Every `/v1/deployment` market this terminal's `marketSettingsLookup` also
 * knows about, matched by its string symbol (identical on both sides - no
 * base/quote/kind matching needed now that the deployment names markets by
 * the same id `/v1/markets` uses). A typed size becomes lots through the
 * market's lot (checked against its on-chain account when the session was
 * built) and this build's own pinned base decimals, never the decimals the
 * service reports.
 */
function bindMarkets(
  session: RollupSession,
  marketSettingsLookup: MarketSettingsLookup,
): Map<string, MarketBinding> {
  const bindings = new Map<string, MarketBinding>();
  for (const market of session.deployment.markets) {
    const settings = marketSettingsLookup(market.symbol);
    // On the next layout the session has already held the entry's decimals to the launch table's.
    const baseDecimals =
      pinnedBaseDecimals(market.symbol) ?? (session.next ? market.baseDecimals : null);
    if (!settings || baseDecimals === null) continue;
    const units = marketUnitsFromChain(BigInt(market.lotSize), baseDecimals);
    bindings.set(market.symbol, {
      marketId: market.symbol,
      numericId: market.marketId,
      units,
      sizeDecimals: decimalPlaces(lotsToSize(units, 1n)),
      priceDecimals: priceDecimalsOf(settings),
      isPerp: market.kind === "perp",
      quoteTokenSymbol: market.quoteToken.symbol,
    });
  }
  return bindings;
}

function bindingByNumericId(
  bindings: Map<string, MarketBinding>,
  numericId: number,
): MarketBinding | null {
  for (const binding of bindings.values()) {
    if (binding.numericId === numericId) return binding;
  }
  return null;
}

/**
 * Trades directly against the real on-chain order book, signed in this
 * browser: nothing but public market data goes through sim-noirwire. See
 * docs/BUILD-NOTES.md, "Rollup trading client," for the full account of how
 * this reconciles against `@noirwire/orderbook` and sim-noirwire's rollup
 * routes, and every assumption it makes.
 */
export class RollupTradingClient implements TradingClient {
  readonly mode = "rollup" as const;
  private readonly storage: KeyValueStore;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly quests: QuestQueue;
  private readonly buildSession: (
    wallet: WalletIdentity,
    deps: RollupSessionDeps,
  ) => Promise<RollupSession>;
  private sessions = new Map<string, OpenSession>();
  /** Sessions started in place of one whose token the rollup refused; a refusal of their own token stops automatic sign-in. */
  private replacements = new WeakSet<OpenSession>();
  /** Wallets whose automatic sign-in has stopped until the owner signs in again. */
  private refused = new Set<string>();
  private generationListeners = new Map<string, Set<() => void>>();
  private refusedListeners = new Map<string, Set<(stopped: boolean) => void>>();
  private orderKeyListeners = new Map<string, Set<(state: OrderKeyState) => void>>();
  private lastOrderKeys = new Map<string, OrderKeyState>();
  private listeners = new Map<string, Set<StateListener>>();
  private errorListeners = new Map<string, Set<(error: Error) => void>>();
  private newestResultsWritten = new Map<string, number>();
  /** Wallets whose view is being rewritten because its snapshot is from before the seat layout changed. */
  private refreshingOld = new Set<string>();
  /** Sessions that have confirmed their seat with the exchange; a session is new after every reconnect. */
  private confirmedSessions = new WeakSet<RollupSession>();
  /** address -> the newest view shown for it, with its session, so the account can be re-valued against newer marks without a read. */
  private lastViews = new Map<string, { session: RollupSession; view: View }>();
  /** address -> perp market id -> the resting orders last read from the view, with the slot's open lots at that moment. */
  private restingByMarket = new Map<string, Map<number, RestingRead>>();
  /** Owner address -> what only the next layout's view states, as last read. */
  private nextReads = new Map<string, NextAccountRead>();
  private nextMarketsRead = new WeakMap<RollupSession, ReadonlyMap<number, NextMarket>>();
  /** Owner address -> numeric market id -> the position's exits as the exchange last listed them. */
  private listedExits = new Map<
    string,
    Map<number, { facts: ListedExitFacts[]; readAtMs: number; stale?: true }>
  >();
  /** Owner address -> numeric market id -> the position's size in lots as last shown, and when it last changed (0 when never seen to change). */
  private positionSizes = new Map<string, Map<number, { base: bigint; changedAtMs: number }>>();
  /** `owner:marketId` -> how many lists of its exits are not answered yet. */
  private listingExits = new Map<string, number>();
  /** `owner:marketId` -> what the last list of its exits was read against, for telling an exit that fired from one taken away. */
  private exitWatch = new Map<string, ExitWatch>();
  /** Owner address -> the exits seen to fill in this page, oldest first. */
  private exitsFilled = new Map<string, FilledExit[]>();
  /** Each wallet's last report on its triggers, by numeric market id: a view carries one market's, and only after a sync. */
  private triggersByMarket = new Map<
    string,
    Map<number, { statuses: TriggerStatuses; resultsWritten: number }>
  >();
  /** `address:market` -> the secret (hex) of an order that may have reached the venue, until its outcome is proven or released. */
  private unresolvedOrders = new Map<string, UnknownHold>();
  /** session -> how many seconds the rollup's clock runs ahead of this device's (negative when behind), and when that was read. */
  private clocks = new WeakMap<RollupSession, { offsetSeconds: number; readAtMs: number }>();
  /** Sessions whose keys are not the view's: they send nothing and show no account until trading is moved here. */
  private away = new WeakMap<RollupSession, AwayState>();
  /** Sessions with a check of a suspect view running, so a burst of pushes reads the view once. */
  private verifying = new WeakSet<RollupSession>();
  /** Sessions with a move running: a second press shares it rather than installing twice. */
  private moving = new WeakMap<RollupSession, Promise<void>>();
  /** session -> the owner nonce of the view that proved its move landed; a view with a lower one predates the move. */
  private movedAtNonce = new WeakMap<RollupSession, number>();
  /**
   * session -> the key set (joined base58) of a view that derives from this
   * device's seed but that the session's keys could not be brought in step
   * with: another tab of this browser traded further than they reach. Such a
   * view is shown, and the next key-signed call rebuilds the session.
   */
  private outOfStep = new WeakMap<RollupSession, string>();

  constructor(private readonly options: RollupTradingClientOptions) {
    this.storage = options.storage ?? browserLocalStorage();
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
    this.now = options.now ?? (() => Date.now());
    this.quests = options.quests ?? sharedQuestQueue(options.simUrl);
    this.buildSession = options.buildSession ?? buildRealSession;
  }

  /** A mainnet client is the one built with the pinned network; it never faucets and opens accounts through the invite-gated routes. */
  private get isMainnet(): boolean {
    return this.options.overrides?.pins !== undefined;
  }

  private sessionDeps(wallet: WalletIdentity): RollupSessionDeps {
    return {
      simUrl: this.options.simUrl,
      overrides: this.options.overrides,
      fetchFn: this.fetchFn,
      now: this.now,
      onOrderKeys: (status) => this.emitOrderKeys(wallet.address, status),
    };
  }

  /**
   * The owner's press of Move trading here, on the session as it stands (a
   * build still running is simply waited for). Replaces the account's keys
   * with one owner signature, unless the stops this would cancel were not
   * what the trader was warned about: then the warning is shown again and
   * nothing is installed. Resolves once the move has finished or stopped; the
   * key status stream shows how it went.
   */
  async moveTradingHere(wallet: WalletIdentity): Promise<void> {
    await this.withSession(wallet, (session) => {
      const running = this.moving.get(session);
      if (running) return running;
      const move = this.moveSession(session).finally(() => this.moving.delete(session));
      this.moving.set(session, move);
      return move;
    });
  }

  private async moveSession(session: RollupSession): Promise<void> {
    const address = session.owner.publicKey.toBase58();
    if (!this.away.has(session)) return;
    if (!session.moveKeysHere) {
      this.emitFailed(address, new Error("This session cannot move trading here"));
      return;
    }
    const shown = this.lastOrderKeys.get(address);
    const warnedOfStops = shown !== undefined && "cancelsStops" in shown && shown.cancelsStops;
    let fresh: View;
    try {
      fresh = await session.client.view();
    } catch (error) {
      this.emitFailed(address, error);
      return;
    }
    await this.admit(session, fresh, true);
    if (!this.away.has(session)) return;
    if (cancelsStops(fresh) && !warnedOfStops) {
      this.emitAway(session, fresh);
      return;
    }
    this.emitOrderKeys(address, { stage: "installing" });
    let thrown: unknown = null;
    try {
      await session.moveKeysHere((waitSecondsLeft) =>
        this.emitOrderKeys(address, { stage: "installing", waitSecondsLeft }),
      );
    } catch (error) {
      if (isWalletDecline(error)) {
        this.emitAway(session, fresh);
        return;
      }
      thrown = error;
    }
    const held = await this.viewHoldingKeys(session);
    if (!held) {
      this.emitFailed(address, thrown ?? new Error("The new trading keys were not found."));
      return;
    }
    if (typeof held.ownerNonce === "number") this.movedAtNonce.set(session, held.ownerNonce);
    this.clearAway(session);
    this.emitState(session, held);
  }

  /**
   * The view read now when it holds this session's keys, else null: the way
   * to settle a move whose outcome is not known, since an install may have
   * landed although the call that made it failed. Keys that derive from this
   * device's seed are brought in step first.
   */
  private async viewHoldingKeys(session: RollupSession): Promise<View | null> {
    try {
      const view = await session.client.view();
      if (!session.holdsKeysOf || session.holdsKeysOf(view)) return view;
      if (!session.keysFromThisSeed?.(view)) return null;
      this.bringInStep(session, view);
      return view;
    } catch {
      return null;
    }
  }

  /**
   * Brings the session's idle keys in line with a view whose keys derive from
   * this device's seed. When they cannot be reached (another tab traded
   * further than the manager looks) the view is still this account's: it is
   * recorded as out of step, for the next key-signed call to rebuild on.
   */
  private bringInStep(session: RollupSession, view: View): void {
    try {
      session.resyncKeys?.(view);
      this.outOfStep.delete(session);
    } catch {
      this.outOfStep.set(session, keySetOf(view));
    }
  }

  /** Whether `view` is older than the view that proved this session's move landed: owner key resets only ever raise the nonce. */
  private predatesMove(session: RollupSession, view: View): boolean {
    const proof = this.movedAtNonce.get(session);
    return proof !== undefined && typeof view.ownerNonce === "number" && view.ownerNonce < proof;
  }

  private emitFailed(address: string, error: unknown): void {
    this.emitOrderKeys(address, {
      stage: "failed",
      reason: userMessage(error).text,
      failure: failureReasonOf(error),
    });
  }

  /** The status for a session that is away, with the warning about stops taken from `view`. Only the wallet's current session changes what the wallet shows. */
  private emitAway(session: RollupSession, view: View): void {
    const state = this.away.get(session);
    if (!state || !this.isCurrent(session)) return;
    this.emitOrderKeys(session.owner.publicKey.toBase58(), {
      stage: state.stage,
      cancelsStops: cancelsStops(view),
    });
  }

  private markAway(session: RollupSession, view: View, stage: AwayState["stage"]): void {
    this.away.set(session, { stage, keys: keySetOf(view) });
    if (!this.isCurrent(session)) return;
    this.triggersByMarket.delete(session.owner.publicKey.toBase58());
    this.emitAway(session, view);
  }

  /** The session holds the account's keys again (or never lost them): it trades, and its seat is confirmed afresh with the keys now live. */
  private clearAway(session: RollupSession): void {
    if (!this.away.delete(session)) return;
    this.confirmedSessions.delete(session);
    if (this.isCurrent(session)) {
      this.emitOrderKeys(session.owner.publicKey.toBase58(), { stage: "ready" });
    }
  }

  /**
   * What a view says about its session, without a read: an away session
   * drops a view whose keys it has already judged; a session whose keys the
   * view holds trades (and is no longer away); anything else is in doubt. A
   * session that is no longer the wallet's current one never changes the
   * wallet's status, so its views are shown as they come.
   */
  private screen(session: RollupSession, view: View): Screened {
    const known = this.away.get(session);
    if (known && known.keys === keySetOf(view)) return "drop";
    if (!session.holdsKeysOf || session.holdsKeysOf(view)) {
      this.outOfStep.delete(session);
      this.clearAway(session);
      return "show";
    }
    if (this.outOfStep.get(session) === keySetOf(view)) return "show";
    return !known && !this.isCurrent(session) ? "show" : "suspect";
  }

  /**
   * A view in doubt is decided by a fresh read, never by one push: a stale or
   * replayed push that the fresh view contradicts changes nothing. Foreign
   * keys that derive from this device's seed are another tab of this browser:
   * the view is shown and the session is not away, whether or not its keys
   * can be brought in step (see `bringInStep`). Any other foreign keys are
   * another device's: the session is away (moved, or still elsewhere when it
   * never held them). A read older than the view that proved a move landed
   * decides nothing. Returns the view to use, or null.
   */
  private async verify(session: RollupSession, pushed: View, fresh: boolean): Promise<View | null> {
    let view = pushed;
    try {
      if (!fresh) view = await session.client.view();
      if (this.predatesMove(session, view)) return null;
      const verdict = this.screen(session, view);
      if (verdict === "show") return view;
      if (verdict === "drop") return null;
      if (session.keysFromThisSeed?.(view)) {
        this.bringInStep(session, view);
        this.clearAway(session);
        return view;
      }
    } catch {
      return null;
    }
    this.markAway(session, view, this.away.get(session)?.stage ?? "moved");
    return null;
  }

  /** The view to show for `view`, or null when the session is away. */
  private async admit(session: RollupSession, view: View, fresh = false): Promise<View | null> {
    const verdict = this.screen(session, view);
    if (verdict === "show") return view;
    if (verdict === "drop") return null;
    return this.verify(session, view, fresh);
  }

  private emitOrderKeys(address: string, status: OrderKeyStatus): void {
    const state: OrderKeyState = { ...status, seedPersisted: orderSeedPersisted() };
    this.lastOrderKeys.set(address, state);
    for (const listener of this.orderKeyListeners.get(address) ?? []) listener(state);
  }

  subscribeOrderKeys(wallet: WalletIdentity, listener: (state: OrderKeyState) => void): () => void {
    const listeners = this.orderKeyListeners.get(wallet.address) ?? new Set();
    this.orderKeyListeners.set(wallet.address, listeners);
    listeners.add(listener);
    const last = this.lastOrderKeys.get(wallet.address);
    if (last) listener(last);
    return () => {
      listeners.delete(listener);
    };
  }

  /** The wallet's session, or a new one when the signer it was built for is no longer the wallet's. */
  private ensureOpen(wallet: WalletIdentity): OpenSession {
    if (this.refused.has(wallet.address)) throw new SessionRefusedError();
    const existing = this.sessions.get(wallet.address);
    if (existing && existing.signer !== wallet.signer) return this.replaceSession(wallet, existing);
    if (existing) {
      existing.closeWhenSettled = false;
      return existing;
    }
    return this.openSession(wallet);
  }

  private async ensureSession(wallet: WalletIdentity): Promise<RollupSession> {
    return this.ensureOpen(wallet).session;
  }

  /**
   * Replaces `stale` with a new session, unless this wallet already has a
   * different one: every caller that found the same session unusable shares
   * the one replacement, so a wallet is never asked to sign in twice at once
   * and one new session never closes another.
   */
  private replaceSession(wallet: WalletIdentity, stale: OpenSession | undefined): OpenSession {
    const current = this.sessions.get(wallet.address);
    if (current && current !== stale) return current;
    const next = this.openSession(wallet);
    if (stale) closeSession(stale);
    // The new session is already the wallet's current one, so anything read
    // because of this signal comes from it.
    for (const listener of this.generationListeners.get(wallet.address) ?? []) listener();
    return next;
  }

  /** Tells `listener` each time this wallet's session is replaced by a new one. */
  subscribeSessionGeneration(wallet: WalletIdentity, listener: () => void): () => void {
    const listeners = this.generationListeners.get(wallet.address) ?? new Set();
    this.generationListeners.set(wallet.address, listeners);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  private refreshSession(wallet: WalletIdentity): Promise<RollupSession> {
    return this.replaceSession(wallet, this.sessions.get(wallet.address)).session;
  }

  private openSession(wallet: WalletIdentity): OpenSession {
    const session = this.buildSession(wallet, this.sessionDeps(wallet));
    const opened: OpenSession = {
      session,
      signer: wallet.signer,
      stopWatching: session.then((built) => {
        opened.built = built;
        if (built.heldAtBuild === false) this.away.set(built, { stage: "elsewhere", keys: "" });
        return this.watchView(built);
      }),
      settled: false,
      closeWhenSettled: false,
    };
    opened.stopWatching.catch(() => {});
    this.sessions.set(wallet.address, opened);
    session.then(
      () => {
        opened.settled = true;
        if (opened.closeWhenSettled && this.sessions.get(wallet.address) === opened) {
          this.sessions.delete(wallet.address);
          closeSession(opened);
        }
      },
      () => {
        // A build that failed is not kept as this wallet's session: the next
        // call builds again rather than rejecting until the wallet is closed.
        opened.settled = true;
        if (this.sessions.get(wallet.address) === opened) this.sessions.delete(wallet.address);
      },
    );
    return opened;
  }

  private isCurrent(session: RollupSession): boolean {
    return this.sessions.get(session.owner.publicKey.toBase58())?.built === session;
  }

  /** Pushes this session's view to the wallet's listeners: once now, then on every change the rollup reports. */
  private async watchView(session: RollupSession): Promise<() => void> {
    const stop = session.client.subscribeView((view) => this.emitState(session, view));
    const address = session.owner.publicKey.toBase58();
    try {
      const view = await this.currentView(session);
      // A missing view reads the same as the SDK's own "not readable" answer.
      if (!view) throw new Error(VIEW_NOT_READABLE_MESSAGE);
      this.emitState(session, view);
    } catch (error) {
      // An away session shows no account; its status already says why.
      if (error instanceof KeysAwayError) return () => void stop();
      const notReadable = isViewNotReadable(error);
      if (notReadable && !wasAccountOpened(this.storage, address)) {
        // This wallet has never been seen with an account: no view yet means
        // it is empty. The subscription reports it once it exists.
        for (const listener of this.listeners.get(address) ?? []) {
          listener(this.emptyState(session));
        }
      } else {
        // A failed read, or an account seen before that now reads as missing
        // (a lagging or refused read looks the same): it stays unknown.
        const failure = notReadable
          ? new Error("This account was opened before but cannot be read right now.")
          : error instanceof Error
            ? scrubError(error)
            : new Error(redactToken(String(error)));
        for (const onError of this.errorListeners.get(address) ?? []) onError(failure);
      }
    }
    return () => void stop();
  }

  private emptyState(session: RollupSession): TraderState {
    return {
      trader: session.owner.publicKey.toBase58(),
      equity: "0",
      balances: {},
      collateral: {
        asset: quoteSymbolOf(session.deployment) ?? "",
        available: "0",
        reserved: "0",
        total: "0",
      },
      positions: {},
      openOrders: [],
      spotAssets: spotAssetsOf(session.deployment),
    };
  }

  /** A view older than one already shown is dropped: the order result and the subscription arrive on separate sockets, in either order. */
  private emitState(session: RollupSession, view: View): void {
    const address = session.owner.publicKey.toBase58();
    if (view.resultsWritten < (this.newestResultsWritten.get(address) ?? 0)) return;
    const screened = this.screen(session, view);
    if (screened === "drop") return;
    if (screened === "suspect") {
      this.checkSuspect(session, view);
      return;
    }
    if (this.needsConfirmation(session, view)) {
      this.refreshOldSnapshot(session);
      return;
    }
    this.newestResultsWritten.set(address, view.resultsWritten);
    markAccountOpened(this.storage, address);
    const state = this.mapViewFrom(session, view);
    for (const listener of this.listeners.get(address) ?? []) listener(state);
  }

  /** Decides a view in doubt from a fresh read, one at a time per session, and shows the view it settles on. */
  private checkSuspect(session: RollupSession, pushed: View): void {
    if (this.verifying.has(session)) return;
    this.verifying.add(session);
    void this.verify(session, pushed, false)
      .then((view) => {
        if (view) this.emitState(session, view);
      })
      .finally(() => this.verifying.delete(session));
  }

  /**
   * A view that must be confirmed (see `needsConfirmation`) is never shown as
   * it stands: a `sync_view` rewrites it from the seat (a refresh only, it
   * never closes or releases anything) and the rewritten view is shown
   * instead. If the confirmation fails the account stays unknown, with the
   * error reported. One refresh runs at a time per wallet.
   */
  private refreshOldSnapshot(session: RollupSession): void {
    const address = session.owner.publicKey.toBase58();
    if (this.refreshingOld.has(address)) return;
    this.refreshingOld.add(address);
    this.confirmedSeat(session)
      .then(({ view }) => this.emitState(session, view))
      .catch((error: unknown) => {
        const failure =
          error instanceof Error ? scrubError(error) : new Error(redactToken(String(error)));
        for (const onError of this.errorListeners.get(address) ?? []) onError(failure);
      })
      .finally(() => this.refreshingOld.delete(address));
  }

  /**
   * Whether a view must be rewritten by a `sync_view` before it is shown: its
   * snapshot is from before the seat layout changed, or it records a seat that
   * this session has not yet confirmed. The release sweep gives back an empty
   * seat without touching its view, so a view last synced while holding funds
   * can show a balance the seat no longer has. A session (a new one follows
   * every reconnect) confirms once, before its first seated view is shown.
   */
  private needsConfirmation(session: RollupSession, view: View): boolean {
    if (view.snapshotOld) return true;
    return (
      view.seatRecorded && !!session.client.confirmSeat && !this.confirmedSessions.has(session)
    );
  }

  /** The view as the rollup shows it, confirmed first when it must not be shown as it stands. A confirmation that fails throws: the old figures are never shown in its place. */
  private async currentView(session: RollupSession): Promise<View> {
    const read = await session.client.view();
    if (!read) return read;
    const view = await this.admit(session, read);
    if (!view) throw new KeysAwayError();
    if (!this.needsConfirmation(session, view)) return view;
    return (await this.confirmedSeat(session)).view;
  }

  /** A `sync_view` read back: whether the seat is held, and the view as it left the program. Throws while the session is away: nothing can be confirmed without this device's keys. */
  private async confirmedSeat(session: RollupSession): Promise<{ seated: boolean; view: View }> {
    if (this.away.has(session)) throw new KeysAwayError();
    if (!session.client.confirmSeat) throw new Error("This session cannot confirm a seat");
    const confirmed = await session.client.confirmSeat(DEFAULT_EXPIRY_SECONDS);
    this.confirmedSessions.add(session);
    session.saveKeyCheckpoint();
    return confirmed;
  }

  /** Whether the account holds a seat right now, confirmed with the exchange (a `sync_view`). The view shown is refreshed from the answer. */
  async confirmSeat(wallet: WalletIdentity): Promise<boolean> {
    return this.withSession(wallet, async (session) => {
      const confirmed = await this.confirmedSeat(session);
      this.emitState(session, confirmed.view);
      return confirmed.seated;
    });
  }

  /**
   * The account as of the newest view shown, valued against the marks as they
   * are now. No read goes out. Null before any view has been shown.
   */
  repriceState(wallet: WalletIdentity): TraderState | null {
    const last = this.lastViews.get(wallet.address);
    return last ? this.mapViewFrom(last.session, last.view) : null;
  }

  /** Ends this wallet's session (its live subscription and background refreshes), if one is open. */
  closeWallet(wallet: WalletIdentity): void {
    this.lastOrderKeys.delete(wallet.address);
    this.lastViews.delete(wallet.address);
    this.triggersByMarket.delete(wallet.address);
    const existing = this.sessions.get(wallet.address);
    if (!existing) return;
    if (!existing.settled) {
      // Still signing in: dropping it here would make the next caller start a
      // second sign-in (a second wallet prompt). It is closed when it lands,
      // unless the wallet asks for it again before then.
      existing.closeWhenSettled = true;
      return;
    }
    this.sessions.delete(wallet.address);
    closeSession(existing);
  }

  /**
   * Runs `fn` against this wallet's session. Building the session again is
   * retried once, and only for a `SessionAuthError` (a failed sign-in, which
   * happens before any call exists); the session is also refreshed first
   * once its sign-in token is about to lapse. `fn` itself is never run
   * twice: nothing it throws says whether something already went out.
   */
  private async withSession<T>(
    wallet: WalletIdentity,
    fn: (session: RollupSession) => Promise<T>,
  ): Promise<T> {
    if (this.refused.has(wallet.address)) throw new SessionRefusedError();
    let open = this.ensureOpen(wallet);
    let session: RollupSession;
    try {
      session = await open.session;
    } catch (error) {
      if (!(error instanceof SessionAuthError) || !retriesSignIn(error.cause)) throw error;
      open = this.replaceSession(wallet, open);
      session = await open.session;
    }
    if (session.tokenExpiresAtMs - this.now() < TOKEN_REFRESH_MARGIN_MS) {
      open = this.replaceSession(wallet, open);
      session = await open.session;
    }
    try {
      const result = await fn(session);
      this.replacements.delete(open);
      return result;
    } catch (error) {
      if (looksUnauthorized(error)) this.recoverRefusedToken(wallet, open);
      throw error;
    }
  }

  /**
   * The rollup no longer accepts this session's token. The first time, forget
   * the token and start a new session, so the next call signs in again instead
   * of failing until a reload. If that new session's freshly signed token is
   * refused too, signing in again on its own would only prompt the owner again
   * and again: stop, and leave it to the owner (`signInAgain`).
   */
  private recoverRefusedToken(wallet: WalletIdentity, failed: OpenSession): void {
    const address = wallet.address;
    if (this.sessions.get(address) !== failed) return;
    clearSignInToken(this.storage, address);
    if (this.replacements.has(failed)) {
      this.sessions.delete(address);
      closeSession(failed);
      this.refused.add(address);
      this.emitRefused(address);
      return;
    }
    this.replacements.add(this.replaceSession(wallet, failed));
  }

  private emitRefused(address: string): void {
    const stopped = this.refused.has(address);
    for (const listener of this.refusedListeners.get(address) ?? []) listener(stopped);
  }

  /** Tells `listener` whether automatic sign-in has stopped for this wallet, now and at every change. */
  subscribeSessionStopped(
    wallet: WalletIdentity,
    listener: (stopped: boolean) => void,
  ): () => void {
    const listeners = this.refusedListeners.get(wallet.address) ?? new Set();
    this.refusedListeners.set(wallet.address, listeners);
    listeners.add(listener);
    listener(this.refused.has(wallet.address));
    return () => {
      listeners.delete(listener);
    };
  }

  /** The owner's own action after automatic sign-in stopped: signs in once more, and stops again if that token is refused too. */
  async signInAgain(wallet: WalletIdentity): Promise<void> {
    this.refused.delete(wallet.address);
    clearSignInToken(this.storage, wallet.address);
    this.emitRefused(wallet.address);
    const open = this.replaceSession(wallet, this.sessions.get(wallet.address));
    this.replacements.add(open);
    await open.session.catch(() => {});
  }

  private bindings(session: RollupSession): Map<string, MarketBinding> {
    return bindMarkets(session, this.options.marketSettingsLookup);
  }

  /** `market` as the session's chain binds it; a market it does not bind is an error. */
  private boundMarket(session: RollupSession, market: string): MarketBinding {
    const binding = this.bindings(session).get(market);
    if (!binding) throw new Error(`${market} was not found on chain`);
    return binding;
  }

  /** When a keyed call sent now can no longer run, on this device's clock. */
  private expiresAtMs(): number {
    return this.now() + DEFAULT_EXPIRY_SECONDS * 1000;
  }

  /** Whether the owner's view exists, as the session's reader sees it: absent only on the SDK's own "not readable" answer. */
  private async viewStatus(session: RollupSession): Promise<AccountStatus> {
    try {
      const view = await session.client.view();
      return view ? "open" : "absent";
    } catch (error) {
      if (looksUnauthorized(error)) throw error;
      return isViewNotReadable(error) ? "absent" : "unknown";
    }
  }

  async rollupReader(wallet: WalletIdentity): Promise<Connection> {
    return this.withSession(wallet, async (session) => {
      if (!session.reader) throw new Error("This session has no rollup connection to read through");
      return session.reader;
    });
  }

  async ownerAuth(): Promise<OwnerAuth> {
    const deployment = await fetchDeployment(
      this.options.simUrl,
      this.options.overrides,
      this.fetchFn,
    );
    return usesOwnerMessages(deployment) ? "message" : "transaction";
  }

  /**
   * The seat's free collateral to the owner's own token account, signed by one
   * of this device's order keys. A refusal and a packet too large for the
   * exchange's market count both leave the key live and move nothing; a send
   * the client stopped waiting for is settled by the view, and one that an
   * owner key replacement made unprovable is reported as such, never as done.
   */
  async withdrawByKey(
    wallet: WalletIdentity,
    atoms: bigint,
    onSigned?: (raw: Uint8Array) => Promise<void>,
  ): Promise<KeyWithdrawal> {
    const count: DispatchCount = { dispatched: 0 };
    try {
      return await this.withSession(wallet, (session) =>
        this.withdrawByKeyIn(session, atoms, onSigned, count),
      );
    } catch (error) {
      throw onSigned && count.dispatched === 0 ? new NotDispatched(error) : error;
    }
  }

  /**
   * The withdrawal in this one session. With `onSigned`, the session's own
   * sending connection (the one its trading client was built on, so the SDK
   * sends through nothing else) hands each signed withdrawal over before it is
   * dispatched, for as long as the call runs and no longer; the session cannot
   * change in between, and the connection is given back in a `finally` that
   * awaits nothing. A connection that cannot be hooked is not used.
   */
  private async withdrawByKeyIn(
    session: RollupSession,
    atoms: bigint,
    onSigned: ((raw: Uint8Array) => Promise<void>) | undefined,
    count: DispatchCount,
  ): Promise<KeyWithdrawal> {
    if (this.away.has(session)) return { kind: "refused", code: PROGRAM_ERROR.notOrderKey };
    let restore = () => {};
    if (onSigned) {
      if (typeof session.reader?.sendRawTransaction !== "function") {
        throw new Error("This session's connection cannot be watched, so it cannot withdraw");
      }
      restore = hookKeyedWithdrawals(
        session.reader,
        new PublicKey(session.deployment.programId),
        onSigned,
        count,
      );
    }
    try {
      try {
        if (!session.client.withdrawByKey) {
          throw new Error("This session cannot withdraw by order key");
        }
        await session.client.withdrawByKey(session.collateralToken, atoms);
      } catch (error) {
        if (error instanceof TransactionFailed) return { kind: "refused", code: error.code };
        if (error instanceof WithdrawalUnknown) {
          const settled = await error.settled;
          if (onSigned && count.dispatched === 0) throw new NotDispatched(error);
          if (settled === null) return { kind: "didNotRun" };
          if ("undetermined" in settled) return { kind: "undetermined" };
        } else if (error instanceof Error && /transaction too large/i.test(error.message)) {
          return { kind: "tooLarge" };
        } else {
          throw error;
        }
      }
    } finally {
      restore();
    }
    session.saveKeyCheckpoint();
    return { kind: "withdrawn" };
  }

  async accountStatus(
    wallet: WalletIdentity,
    options: { fresh?: boolean } = {},
  ): Promise<AccountStatus> {
    if (options.fresh) return this.settledStatus(wallet);
    try {
      return await this.withSession(wallet, (session) => this.viewStatus(session));
    } catch (error) {
      return signInDeclined(error) ? "declined" : "unknown";
    }
  }

  /**
   * Whether the market's maker list is on right now, read from its account.
   * On mainnet an order is sent as immediate-or-cancel whenever this is true
   * or cannot be read, so a switch made after the session was built can
   * never let a limit rest. Test builds do not ask.
   */
  private async makersListedNow(session: RollupSession, numericId: number): Promise<boolean> {
    if (!this.isMainnet) return false;
    try {
      if (!session.readMakersListed) return true;
      return await session.readMakersListed(numericId);
    } catch {
      return true;
    }
  }

  async makersListedMarkets(wallet: WalletIdentity): Promise<ReadonlySet<string>> {
    return this.withSession(wallet, async (session) => {
      const listed = new Set<string>();
      for (const [symbol, binding] of this.bindings(session)) {
        if (await this.makersListedNow(session, binding.numericId)) listed.add(symbol);
      }
      return listed;
    });
  }

  async marketLimits(wallet: WalletIdentity): Promise<ReadonlyMap<string, MarketLimits>> {
    return this.withSession(wallet, async (session) => {
      const limits = new Map<string, MarketLimits>();
      for (const [symbol, binding] of this.bindings(session)) {
        const chain = session.limits?.get(binding.numericId);
        if (!chain) continue;
        const funding = session.funding?.get(binding.numericId);
        limits.set(symbol, {
          ...(funding && { funding }),
          imBps: chain.imBps,
          mmBps: chain.mmBps,
          takerFeeBps: chain.takerFeeBps,
          ...(chain.liqPenaltyBps !== undefined && { liqPenaltyBps: chain.liqPenaltyBps }),
          bandBps: chain.bandBps,
          minSize: lotsToSize(binding.units, chain.minSize),
          minNotional: quoteAtomsToAmount(chain.minNotional),
          positionCap: lotsToSize(binding.units, chain.positionCap),
          maxOpenOrders: chain.maxOpenOrders,
        });
      }
      return limits;
    });
  }

  /**
   * How many seconds the rollup's clock runs ahead of this device's, read from
   * the rollup and kept for a few minutes. Null when it cannot be read, in which
   * case this device's clock stands in for it.
   */
  private async clockOffsetSeconds(session: RollupSession): Promise<number | null> {
    const known = this.clocks.get(session);
    const sinceRead = known ? this.now() - known.readAtMs : 0;
    if (known && sinceRead >= 0 && sinceRead < CLOCK_FRESH_FOR_MS) return known.offsetSeconds;
    if (!session.reader) return known?.offsetSeconds ?? null;
    try {
      const rollupSeconds = await rollupClockSeconds(session.reader);
      const offsetSeconds = rollupSeconds - Math.floor(this.now() / 1000);
      this.clocks.set(session, { offsetSeconds, readAtMs: this.now() });
      return offsetSeconds;
    } catch {
      return known?.offsetSeconds ?? null;
    }
  }

  /** The rollup's clock now, in unix milliseconds, read from the rollup this moment and never from a kept reading; null when it cannot be read. */
  async rollupNowMs(wallet: WalletIdentity): Promise<number | null> {
    return this.withSession(wallet, async (session) => {
      if (!session.reader) return null;
      try {
        const rollupSeconds = await rollupClockSeconds(session.reader);
        this.clocks.set(session, {
          offsetSeconds: rollupSeconds - Math.floor(this.now() / 1000),
          readAtMs: this.now(),
        });
        return rollupSeconds * 1000;
      } catch {
        return null;
      }
    });
  }

  /** The rollup's clock against this device's, in milliseconds (positive when the rollup is ahead); null while it has not been read. */
  async clockOffsetMs(wallet: WalletIdentity): Promise<number | null> {
    return this.withSession(wallet, async (session) => {
      const offsetSeconds = await this.clockOffsetSeconds(session);
      return offsetSeconds === null ? null : offsetSeconds * 1000;
    });
  }

  async sessionDeployment(wallet: WalletIdentity): Promise<PublicDeployment> {
    return this.withSession(wallet, async (session) => session.deployment);
  }

  /** The view as a fresh session reads it, which sees an account opened after the earlier session was built. */
  private async settledStatus(wallet: WalletIdentity): Promise<AccountStatus> {
    if (this.refused.has(wallet.address)) return "unknown";
    try {
      return await this.viewStatus(await this.refreshSession(wallet));
    } catch (error) {
      return signInDeclined(error) ? "declined" : "unknown";
    }
  }

  async openAccount(wallet: WalletIdentity, invite?: string): Promise<OpenAccountOutcome> {
    if (!this.isMainnet) {
      // Nothing to do ahead of funding: there is no bare "open without
      // funding" route, and deriving the owner/order keys (ensureSession) has
      // no network cost worth doing eagerly. See `fund()`.
      try {
        await this.ensureSession(wallet);
      } catch {
        // Best effort, matching DevTradingClient.openAccount.
      }
      return { kind: "notAvailable" };
    }
    try {
      return await this.openThroughGate(wallet, invite);
    } catch (error) {
      scrubError(error);
      const reason =
        error instanceof SignedTransactionRefused || error instanceof OwnerActionRefused
          ? error.reason
          : userMessage(error, { nothingSent: true }).text;
      return { kind: "notSent", reason: redactToken(reason), failure: failureReasonOf(error) };
    }
  }

  /**
   * Opens the account through sim-noirwire's invite-gated routes, signing
   * only a transaction rebuilt and compared here (`isExpectedOpen`) and only
   * accepting the wallet's answer when it is that same transaction
   * (`signChecked`). An answer that leaves it doubtful whether the account
   * was opened is settled by reading the view, never by guessing.
   */
  private async openThroughGate(
    wallet: WalletIdentity,
    invite?: string,
    refreshed = false,
  ): Promise<OpenAccountOutcome> {
    const session = await this.withSession(wallet, (built) => Promise.resolve(built));
    const before = await this.withSession(wallet, (current) => this.viewStatus(current));
    if (before === "open") {
      markAccountOpened(this.storage, wallet.address);
      return { kind: "alreadyOpen" };
    }
    if (before === "unknown") {
      throw new Error("Your account could not be read, so it was not opened. Nothing was sent.");
    }
    if (await this.walletBalanceElsewhere(session.owner.publicKey)) {
      return { kind: "notSent", reason: WALLET_BALANCE_ELSEWHERE };
    }
    if (usesOwnerMessages(session.deployment)) {
      return this.openByMessage(wallet, session, invite, refreshed);
    }
    const owner = session.owner.publicKey;
    const orderKeys = session.orderKeyPublicKeys.map((key) => new PublicKey(key));
    const prepared = await prepareOpen(
      {
        simUrl: this.options.simUrl,
        owner: owner.toBase58(),
        orderKeys: session.orderKeyPublicKeys,
        invite,
      },
      this.fetchFn,
    );
    if (prepared.kind === "otherMode")
      return this.openAgainOnCurrentMode(wallet, invite, refreshed);
    if (prepared.kind !== "prepared") return this.afterRefusal(wallet, prepared);
    // An account call is built for the exchange's word read fresh, or the
    // session's own layout when the word cannot be read.
    const read = await freshLayout(session);
    const layout = read === "unknown" ? layoutOfSession(session) : read;
    if (layout === "moving") return { kind: "notSent", reason: MOVING_REASON };
    const refusal = isExpectedOpen(prepared.transaction, {
      programId: trustedProgramId(this.options.overrides),
      gate: session.gate,
      owner,
      orderKeys,
      nowMs: this.now(),
      expiresAtMs: prepared.expiresAtMs,
      next: layout === "next",
    });
    if (refusal) return { kind: "notSent", reason: refusal, failure: "server_refused" };
    const signed = await signChecked(session.owner, prepared.transaction);
    const submitted = await submitOpen(
      { simUrl: this.options.simUrl, owner: owner.toBase58(), signedTx: signed },
      this.fetchFn,
    );
    if (submitted.kind === "rejected" && submitted.status === BAD_REQUEST) {
      return this.afterRejectedSubmit(wallet, submitted);
    }
    if (submitted.kind !== "submitted") return this.afterRefusal(wallet, submitted);
    markAccountOpened(this.storage, wallet.address);
    await this.settledStatus(wallet);
    return { kind: "opened", reference: submitted.reference };
  }

  private async walletBalanceElsewhere(owner: PublicKey): Promise<boolean> {
    const pins = this.options.overrides?.pins;
    if (!pins || !this.options.solana) {
      throw new Error("Your wallet could not be checked, so the account was not opened.");
    }
    return walletBalanceElsewhere(
      this.options.solana,
      owner,
      new PublicKey(pins.usdcMint),
      new PublicKey(pins.validator),
    );
  }

  /**
   * The deployment was switched between the two ways of opening accounts
   * since this page read it, and the service answered the other way. Nothing
   * was signed yet: the description is read again, the session is rebuilt on
   * it and the open runs once more. A second disagreement asks for a reload.
   */
  private async openAgainOnCurrentMode(
    wallet: WalletIdentity,
    invite: string | undefined,
    refreshed: boolean,
  ): Promise<OpenAccountOutcome> {
    if (refreshed) return { kind: "notSent", reason: OPEN_MODE_CHANGED_REASON };
    forgetDeployment(this.options.simUrl);
    await this.refreshSession(wallet);
    return this.openThroughGate(wallet, invite, true);
  }

  /**
   * A 400 on a transaction-mode submit. When the deployment now opens
   * accounts by message, the request opened nothing: the mode and the account
   * status are read again and the trader starts the open over, the old signed
   * bytes never resent. Any other 400 stays the refusal it was.
   */
  private async afterRejectedSubmit(
    wallet: WalletIdentity,
    refusal: OpenRefusal,
  ): Promise<OpenAccountOutcome> {
    forgetDeployment(this.options.simUrl);
    let fresh: RollupSession;
    try {
      fresh = await this.refreshSession(wallet);
    } catch {
      return this.afterRefusal(wallet, refusal);
    }
    if (!usesOwnerMessages(fresh.deployment)) return this.afterRefusal(wallet, refusal);
    const status = await this.viewStatus(fresh).catch(() => "unknown");
    if (status === "open") {
      markAccountOpened(this.storage, wallet.address);
      return { kind: "alreadyOpen" };
    }
    return { kind: "notSent", reason: OPEN_MODE_RETRY_REASON };
  }

  /**
   * Opens the account by a message the owner signs, on a deployment that says
   * so. The service answers only with the expiry; the text is built here from
   * this session's own owner, its device order keys and the pinned program,
   * never from anything the service sends, and the wallet is never shown a
   * transaction.
   */
  private async openByMessage(
    wallet: WalletIdentity,
    session: RollupSession,
    invite: string | undefined,
    refreshed: boolean,
  ): Promise<OpenAccountOutcome> {
    const owner = session.owner.publicKey;
    const orderKeys = session.orderKeyPublicKeys.map((key) => new PublicKey(key));
    const prepared = await prepareOpenMessage(
      {
        simUrl: this.options.simUrl,
        owner: owner.toBase58(),
        orderKeys: session.orderKeyPublicKeys,
        invite,
      },
      this.fetchFn,
    );
    if (prepared.kind === "otherMode")
      return this.openAgainOnCurrentMode(wallet, invite, refreshed);
    if (prepared.kind !== "prepared") return this.afterRefusal(wallet, prepared);
    const refusal = isExpectedOpenWindow(prepared.expiresAtMs, this.now());
    if (refusal) return { kind: "notSent", reason: refusal, failure: "request_timeout" };
    const programId = trustedProgramId(this.options.overrides);
    let signed: Awaited<ReturnType<typeof signOwnerAction>>;
    try {
      signed = await signOwnerAction(
        session.owner,
        ownerActionText("open", programId, owner, orderKeys, prepared.expiresAt),
        { action: "open", programId, keys: orderKeys, expiresAt: prepared.expiresAt },
      );
    } catch (error) {
      if (error instanceof OwnerActionRefused || !messageDeclined(error)) throw error;
      return { kind: "notSent", reason: "You declined the message", failure: "wallet_declined" };
    }
    const submitted = await submitOpenMessage(
      {
        simUrl: this.options.simUrl,
        owner: owner.toBase58(),
        signature: signed.signature,
        expiresAt: prepared.expiresAt,
      },
      this.fetchFn,
    );
    if (submitted.kind !== "submitted") return this.afterRefusal(wallet, submitted);
    markAccountOpened(this.storage, wallet.address);
    await this.settledStatus(wallet);
    return { kind: "opened", reference: submitted.reference };
  }

  /** A refusal of the open service as an outcome; the two that leave the account possibly open are settled by the view first. */
  private async afterRefusal(
    wallet: WalletIdentity,
    refusal: OpenRefusal,
  ): Promise<OpenAccountOutcome> {
    if (refusal.kind !== "mayBeOpen" && refusal.kind !== "accountOpen") {
      return { kind: "refused", refusal };
    }
    if ((await this.settledStatus(wallet)) === "open") {
      markAccountOpened(this.storage, wallet.address);
      return { kind: "alreadyOpen" };
    }
    return { kind: "refused", refusal: { kind: "mayBeOpen" } };
  }

  async knownNoFaucet(): Promise<boolean> {
    if (this.isMainnet) return true;
    return readFlag(this.storage, noFaucetKey(trustedProgramId(this.options.overrides)));
  }

  async fund(wallet: WalletIdentity): Promise<FundOutcome> {
    if (await this.knownNoFaucet()) return { kind: "noFaucet" };
    const session = await this.ensureSession(wallet);
    try {
      await session.client.view();
      markAccountOpened(this.storage, wallet.address);
      return { kind: "alreadyFunded" };
    } catch {
      // No view yet: account is not open. Fall through to open + fund.
    }
    const outcome = await openAndFund(
      this.options.simUrl,
      session.owner,
      session.orderKeyPublicKeys,
      session.collateralToken,
      this.fetchFn,
      trustedProgramId(this.options.overrides),
      session.next ? { principal: session.next.pages.principal } : undefined,
    );
    if (outcome.kind === "noFaucet") {
      writeFlag(this.storage, noFaucetKey(trustedProgramId(this.options.overrides)));
    }
    if (outcome.kind === "granted") {
      markAccountOpened(this.storage, wallet.address);
      // The session's client was built before the account existed, so its
      // reader may not yet see the view; a fresh session re-establishes it
      // cleanly rather than guessing whether a retry is needed.
      const funded = await this.refreshSession(wallet);
      await this.showGrantedBalance(funded);
    }
    return outcome;
  }

  /**
   * A deposit credits the ledger's seat, not the trader's view: only an
   * instruction signed by an order key copies the seat across. The copy can
   * run before the deposit has landed, so it is repeated until the view
   * shows the collateral.
   */
  private async showGrantedBalance(session: RollupSession): Promise<void> {
    const anyMarket = session.deployment.markets[0];
    if (!anyMarket) return;
    for (let attempt = 0; attempt < GRANT_SYNC_ATTEMPTS; attempt += 1) {
      try {
        await session.client.syncView(anyMarket.marketId);
        session.saveKeyCheckpoint();
        const view = await session.client.view();
        this.emitState(session, view);
        const collateral = this.mapViewFrom(session, view).collateral;
        if (collateral && Number(collateral.total) > 0) return;
      } catch {
        // Not readable yet: the next attempt asks again.
      }
      await new Promise((resolve) => setTimeout(resolve, GRANT_SYNC_GAP_MS));
    }
  }

  async placeOrder(wallet: WalletIdentity, order: NewOrderInput): Promise<PlaceOrderResult> {
    const held = this.heldOrder(wallet, order.market);
    if (held) throw new OrderOutcomeUnknownError(held);
    return this.keyedPath(wallet, orderRefusedWith, async (_session, send) => {
      const attempt = await send((live) => this.placeOnce(wallet, live, order));
      if (order.reduceOnly && attempt.refusal === PROGRAM_ERROR.reduceOnlyWouldIncrease) {
        return this.explainReduceRefusal(attempt.session, order, attempt.value);
      }
      return attempt.value;
    });
  }

  /**
   * The one boundary every order-key path crosses. An away session refuses
   * before anything else runs (the path's own checks come after, so an away
   * session never reaches them); otherwise `body` gets the session and a
   * `send` that runs one key-signed call with the NotOrderKey recovery below.
   * Every refusal made here goes through the path's own `withReason`, which
   * turns a plain reason into that path's result shape, keeping what the
   * attempted result carried when there was one.
   */
  private keyedPath<T>(
    wallet: WalletIdentity,
    withReason: (reason: string, attempted?: T) => T,
    body: (session: RollupSession, send: KeyedSend<T>) => Promise<T>,
  ): Promise<T> {
    return this.withSession(wallet, async (session) => {
      if (this.away.has(session)) return withReason(KEYS_AWAY_REASON);
      const layout = await freshLayout(session);
      if (layout === "moving") return withReason(MOVING_REASON);
      // The session's calls were built for the layout it was opened on: one
      // opened on the other layout is ended, and the next call opens anew.
      if (layout !== "unknown" && layout !== layoutOfSession(session)) {
        this.closeWallet(wallet);
        return withReason(LAYOUT_CHANGED_REASON);
      }
      await session.next?.refresh?.();
      return body(session, (run) => this.sendKeyed(wallet, session, withReason, run));
    });
  }

  /** Whether this session's exits are read from the exchange's list: the next layout's perpetuals, while exits are switched on. */
  private listsExits(session: RollupSession, binding: MarketBinding): boolean {
    const { next } = session;
    return (
      !!next &&
      binding.isPerp &&
      session.client.listExits !== undefined &&
      gateOpen(next.gates, NEXT_GATE.attachedExits)
    );
  }

  /**
   * Lists the position's exits on `binding`'s market into the owner's view and
   * keeps them as the exits shown. A list that fails keeps the last one,
   * marked stale, so an exit it held is never shown as live. Null when the
   * list could not be read.
   */
  private async listExitsOn(
    session: RollupSession,
    binding: MarketBinding,
  ): Promise<ListedExitFacts[] | null> {
    const { client } = session;
    if (this.away.has(session) || !client.listExits || !this.listsExits(session, binding)) {
      return null;
    }
    const owner = session.owner.publicKey.toBase58();
    const kept = this.listedExits.get(owner) ?? new Map();
    this.listedExits.set(owner, kept);
    const listing = `${owner}:${binding.numericId}`;
    this.listingExits.set(listing, (this.listingExits.get(listing) ?? 0) + 1);
    const listedFromMs = this.now();
    try {
      const listed = await client.listExits(binding.numericId, DEFAULT_EXPIRY_SECONDS);
      session.saveKeyCheckpoint();
      if (resultRefusalNumber(listed) !== null) throw new Error("the list was refused");
      this.watchExits(session, binding, kept.get(binding.numericId), listed.exits);
      kept.set(binding.numericId, { facts: listed.exits, readAtMs: this.now() });
      const handles = listed.exits.map((exit) => exit.handle);
      releaseGoneExits(this.storage, owner, binding.marketId, handles, listedFromMs);
      return listed.exits;
    } catch {
      const last = kept.get(binding.numericId);
      if (last) kept.set(binding.numericId, { ...last, stale: true });
      return null;
    } finally {
      const left = (this.listingExits.get(listing) ?? 1) - 1;
      if (left > 0) this.listingExits.set(listing, left);
      else this.listingExits.delete(listing);
    }
  }

  /** Lists the exits again after something that may have changed them, then shows the account with them. */
  private async relistExits(session: RollupSession, binding: MarketBinding): Promise<void> {
    if (!this.listsExits(session, binding)) return;
    await this.listExitsOn(session, binding);
    await this.showViewNow(session);
  }

  /**
   * The exits an order carries, in the order sent: as many as fit beside it,
   * the guaranteed pair first. A refusal means the order is not sent at all.
   */
  private exitsToCarry(
    session: RollupSession,
    binding: MarketBinding,
    order: NewOrderInput,
    sent: Parameters<typeof exitsThatFit>[3],
  ): { split: SplitExits<OrderExit>; carried: NextExit[] } | { refused: string } | null {
    if (!order.exits?.length) return null;
    const { next } = session;
    if (!next) return { refused: EXITS_NOT_CARRIED_REASON };
    const exitsOn = gateOpen(next.gates, NEXT_GATE.attachedExits);
    if (!exitsOn) return { refused: TRIGGERS_NOT_LIVE_REASON };
    const ordered = splitExitRows(order.exits, order.exits.length).travels;
    let exits: NextExit[];
    try {
      exits = ordered.map((exit) => ({
        kind: exit.kind,
        trigger: priceToChainAtoms(binding.units, exit.price),
        worst: exit.worstPrice === null ? 0n : priceToChainAtoms(binding.units, exit.worstPrice),
        size: exit.size === null ? 0n : sizeToLots(binding.units, exit.size),
        secret: randomSecret(),
      }));
    } catch {
      return { refused: EXIT_STEP_REASON };
    }
    if (carriedSpecsOf(exits, sent.size) === null) return { refused: EXIT_SHARES_REASON };
    const fit = exitsThatFit(
      next.calls.programId,
      next.pages,
      session.owner.publicKey,
      sent,
      binding.numericId,
      exits,
    );
    return { split: splitExitRows(order.exits, fit), carried: exits.slice(0, fit) };
  }

  /**
   * Another tab or device that used an order key leaves this one holding a
   * dead key, which the program refuses as NotOrderKey. The refusal ran
   * nothing, so the view is read: if it holds none of this session's keys,
   * another device took over and nothing is retried; otherwise one resync and
   * one more try is safe, and a second refusal means another tab is still
   * trading on the account with this device's keys. Returns the session the
   * result came from: a rebuilt one when the keys fell behind.
   */
  private async sendKeyed<T>(
    wallet: WalletIdentity,
    session: RollupSession,
    withReason: (reason: string, attempted?: T) => T,
    run: (live: RollupSession) => Promise<KeyedAttempt<T>>,
  ): Promise<KeyedAttempt<T> & { session: RollupSession }> {
    let live = session;
    let attempt = await run(live);
    const refusedWith = (reason: string) => ({
      ...attempt,
      value: withReason(reason, attempt.value),
      session: live,
    });
    if (attempt.refusal === PROGRAM_ERROR.notSeated) await this.showUnseatedView(live);
    if (attempt.refusal !== PROGRAM_ERROR.notOrderKey) return { ...attempt, session: live };
    const resync = await this.resyncKeys(live);
    if (resync === "moved") return refusedWith(KEYS_AWAY_REASON);
    if (resync === "behind") {
      const rebuilt = await this.rebuiltSession(wallet, live);
      if (!rebuilt) return refusedWith(KEYS_REBUILD_FAILED_REASON);
      live = rebuilt;
    }
    if (resync === "resynced" || resync === "behind") attempt = await run(live);
    return attempt.refusal === PROGRAM_ERROR.notOrderKey
      ? refusedWith(KEYS_IN_USE_ELSEWHERE_REASON)
      : { ...attempt, session: live };
  }

  /**
   * The wallet's session rebuilt from the checkpoint this device saved, for a
   * call whose keys fell behind the keys another tab of this browser
   * installed. The build restores the keys from the view and needs no wallet
   * signature while the sign-in token is cached. Every caller that found the
   * same session behind shares the one rebuild (see `replaceSession`). Null
   * when the rebuild fails or the rebuilt session still cannot sign.
   */
  private async rebuiltSession(
    wallet: WalletIdentity,
    behind: RollupSession,
  ): Promise<RollupSession | null> {
    const open = this.sessions.get(wallet.address);
    const target = open?.built === behind ? this.replaceSession(wallet, open) : open;
    if (!target) return null;
    try {
      const rebuilt = await target.session;
      return this.away.has(rebuilt) || rebuilt === behind ? null : rebuilt;
    } catch {
      return null;
    }
  }

  /**
   * The program refused a call because the account holds no seat: the view
   * still shown may be from before the seat was given back. A `sync_view`
   * repairs the view (it only refreshes, it never closes or releases
   * anything), and the account is then shown empty with the prompt to deposit.
   */
  private async showUnseatedView(session: RollupSession): Promise<void> {
    try {
      this.emitState(session, (await this.confirmedSeat(session)).view);
    } catch {
      // The subscription still delivers the repaired view.
    }
  }

  private async resyncKeys(session: RollupSession): Promise<KeyResync> {
    if (!session.resyncKeys) return "unreadable";
    let view: View | null;
    try {
      const read = await session.client.view();
      if (this.predatesMove(session, read)) return "unreadable";
      view = await this.admit(session, read, true);
    } catch {
      return "unreadable";
    }
    if (!view) return "moved";
    try {
      session.resyncKeys(view);
      this.outOfStep.delete(session);
      return "resynced";
    } catch {
      try {
        return session.keysFromThisSeed?.(view) ? "behind" : "unreadable";
      } catch {
        return "unreadable";
      }
    }
  }

  /**
   * A reduce-only order is refused when there is nothing left to reduce. The
   * account view only changes when the program is asked to sync it, so a
   * position closed by liquidation still shows until then: sync, read again,
   * and say so when the position is gone or smaller than it was shown.
   */
  private async explainReduceRefusal(
    session: RollupSession,
    order: NewOrderInput,
    refused: PlaceOrderResult,
  ): Promise<PlaceOrderResult> {
    const shown = this.lastViews.get(session.owner.publicKey.toBase58());
    const before = shown
      ? this.mapViewFrom(shown.session, shown.view).positions[order.market]
      : null;
    const binding = this.bindings(session).get(order.market);
    try {
      if (binding) {
        try {
          await session.client.syncView(binding.numericId, DEFAULT_EXPIRY_SECONDS);
          session.saveKeyCheckpoint();
        } catch {
          // The read below still shows whatever the view holds now.
        }
      }
      const view = await session.client.view();
      this.emitState(session, view);
      const after = this.mapViewFrom(session, view).positions[order.market];
      const reduced =
        !after || (before && Math.abs(Number(after.size)) < Math.abs(Number(before.size)));
      return reduced ? { ...refused, reason: POSITION_ALREADY_REDUCED_REASON } : refused;
    } catch {
      return refused;
    }
  }

  /** Whether the order is outside this session's crossing band (from the current mark), under its minimum size, or under its minimum value. */
  private breaksSessionLimits(
    session: RollupSession,
    binding: MarketBinding,
    order: NewOrderInput,
    price: bigint,
    size: bigint,
  ): boolean {
    const chain = session.limits?.get(binding.numericId);
    if (!chain) return false;
    if (size < chain.minSize || price * size < chain.minNotional) return true;
    const mark = this.options.marketSettingsLookup(binding.marketId)?.markPrice;
    return mark != null && priceOutsideBand(order.side, order.price, mark, chain.bandBps);
  }

  /** The lots to send: the typed size, except that a full reduce-only close is lifted to what the minimums need, which the program trims to the position. */
  private sizeToSend(
    session: RollupSession,
    binding: MarketBinding,
    order: NewOrderInput,
    price: bigint,
  ): bigint {
    const requested = sizeToLots(binding.units, order.size);
    const chain = session.limits?.get(binding.numericId);
    if (!order.reduceOnly || !chain) return requested;
    const shownSeat = this.lastViews.get(session.owner.publicKey.toBase58())?.view.snapshot.seat;
    const held = shownSeat ? positionOn(shownSeat, binding.numericId).base : 0n;
    return reduceOnlyLots({
      requested,
      position: held,
      price,
      minSize: chain.minSize,
      minNotional: chain.minNotional,
    });
  }

  private async placeOnce(
    wallet: WalletIdentity,
    session: RollupSession,
    order: NewOrderInput,
  ): Promise<KeyedAttempt<PlaceOrderResult>> {
    const binding = this.boundMarket(session, order.market);
    const price = priceToChainAtoms(binding.units, order.price);
    const size = this.sizeToSend(session, binding, order, price);
    // The session picked for this send may be a newer one than the form
    // validated against (a token refresh during the submit): check the order
    // against its limits, and send nothing if they no longer allow it.
    if (this.breaksSessionLimits(session, binding, order, price, size)) {
      return { value: SETTINGS_CHANGED_RESULT, refusal: null };
    }
    const makersListedNow = await this.makersListedNow(session, binding.numericId);
    const secret = randomSecret();
    const offsetSeconds = (await this.clockOffsetSeconds(session)) ?? 0;
    const expiry = expiryFor(order.goodFor, Math.floor(this.now() / 1000) + offsetSeconds);
    const expiresAtMs = this.expiresAtMs();
    const chain = session.limits?.get(binding.numericId);
    const refusalContext = {
      maxPriceAgeSeconds: session.maxPriceAgeSeconds?.get(binding.numericId),
      isPerp: binding.isPerp,
      side: order.side,
      reduceOnly: !!order.reduceOnly,
      limit: order.type === "limit",
      positionCap: chain && lotsToSize(binding.units, chain.positionCap, binding.sizeDecimals),
      maxOpenOrders: chain?.maxOpenOrders,
      makerLimit: session.next !== undefined,
    };
    const sent = {
      side: SIDE_CODE[order.side],
      orderType: ORDER_TYPE_CODE[wireOrderType(order.type, makersListedNow, order.reduceOnly)],
      price,
      size,
      reduceOnly: !!order.reduceOnly,
      expiry,
      secret,
    };
    const exits = this.exitsToCarry(session, binding, order, { ...sent, expiry: expiry ?? 0n });
    if (exits && "refused" in exits) {
      return { value: orderRefusedWith(exits.refused), refusal: null };
    }
    // Tracked before the send, so an order that lands after this call
    // gave up on it still has its fills recognised as this trader's own.
    // Its exits' secrets too: each exit fires an order of its own carrying one.
    trackSecret(this.storage, wallet.address, order.market, secret);
    const exitSecrets = exits?.carried.map((exit) => exit.secret) ?? [];
    if (exits) trackExitSecrets(this.storage, wallet.address, order.market, exits.carried);
    this.exitsChangedHere(session, binding, true);
    // From here the order may be on the venue: it counts as sent, and the
    // market stays held, in storage too, until a result proves otherwise.
    const hold: UnknownHold = {
      market: order.market,
      side: order.side,
      type: order.type,
      size: order.size,
      price: order.price,
      tag: bytesToHex(secret),
      sentAtMs: this.now(),
      orderExpiresAtMs: expiry === undefined ? null : (Number(expiry) - offsetSeconds) * 1000,
    };
    if (!this.holdOrder(wallet, hold)) {
      untrackSecret(this.storage, wallet.address, secret, ...exitSecrets);
      throw new Error("Could not record this order on this device first, so it was not sent.");
    }
    this.quests.enqueue(wallet.address, order.market, bytesToHex(secret));
    let result: PlaceOrderResult | null = null;
    let placed: Placed | null = null;
    let refusal: number | null = null;
    if (exits) session.next?.calls.carryExits(secret, exits.carried, size);
    try {
      placed = await session.client.placeOrder(binding.numericId, sent, {
        expirySeconds: DEFAULT_EXPIRY_SECONDS,
        pushWaitMs: RESULT_PUSH_WAIT_MS,
      });
    } catch (error) {
      // OrderInvalid (refused before signing), TransactionFailed (landed
      // and refused), or every order-key slot busy: all map to the
      // ordinary rejected state, like a book-dependent refusal, rather
      // than reaching the submit button's generic error path.
      // OutcomeUnknown (sent, and may still run) becomes a pending result.
      const mapped =
        thrownToResult(error, refusalContext) ??
        placeUnknownToResult(
          error,
          binding.units,
          binding.sizeDecimals,
          expiresAtMs,
          refusalContext,
        );
      // The package wraps every failure after its send begins in
      // `OutcomeUnknown` or `TransactionFailed`. Anything else it throws
      // (a market or blockhash read, a refused signature, no connection)
      // came before the transaction left, so nothing is held for it.
      if (!mapped) untrackSecret(this.storage, wallet.address, secret, ...exitSecrets);
      refusal = refusalNumberOf(error);
      this.releaseUnknownOutcome(wallet, order.market);
      result = mapped ?? orderRefusedWith(NOT_SENT_REASON);
    } finally {
      session.next?.calls.release(secret);
    }
    if (placed) {
      let heldExits: HeldExit[] = [];
      // The order ran: failing to read its result back leaves the market held.
      try {
        result = placedToResult(
          placed,
          binding.units,
          binding.sizeDecimals,
          expiresAtMs,
          refusalContext,
        );
        if (placed.outcome !== "unknown") this.emitState(session, placed.view);
        if (placed.outcome === "placed") refusal = resultRefusalNumber(placed.result);
        if (exits && placed.outcome === "placed" && result.status !== "rejected") {
          const written = carriedExitResults(placed);
          result = { ...result, exits: exitsOutcomeOf(exits.split, written) };
          heldExits = heldExitsOf(exits.carried, written);
        }
      } catch {
        throw new OrderOutcomeUnknownError(hold);
      }
      this.releaseUnknownOutcome(wallet, order.market);
      // Pinned before the exits are listed again, so a list that no longer
      // holds one (it fired at once) releases it.
      pinExitSecrets(this.storage, wallet.address, heldExits, this.now());
      if (placed.outcome === "placed") void this.relistExits(session, binding);
    }
    if (!result) throw new OrderOutcomeUnknownError(hold);
    session.saveKeyCheckpoint();
    // `tag` is the handle the witness rail uses to find this order's own
    // fills (Terminal.tsx tracks it as `trackedTag`, matched against
    // `OwnFillRecord.tag`). Dev mode's tag is the venue-assigned number;
    // rollup mode has none, so the order's own secret (hex) plays the
    // same role here - `ownFills.ts` sets the exact same string on every
    // fill it derives for this secret.
    return { value: { ...result, tag: bytesToHex(secret) }, refusal };
  }

  /** The held order for this wallet and market: from memory, else from storage (a reload, a second tab). */
  private heldOrder(wallet: WalletIdentity, market: string): UnknownHold | null {
    return (
      this.unresolvedOrders.get(`${wallet.address}:${market}`) ??
      loadHolds(this.storage, wallet.address)[market] ??
      null
    );
  }

  /** False when the hold could not be written to storage: nothing is held then, and the order must not be sent. */
  private holdOrder(wallet: WalletIdentity, hold: UnknownHold): boolean {
    if (!saveHold(this.storage, wallet.address, hold)) return false;
    this.unresolvedOrders.set(`${wallet.address}:${hold.market}`, hold);
    return true;
  }

  async readUnknownOutcome(wallet: WalletIdentity, market: string): Promise<UnknownHold | null> {
    return this.heldOrder(wallet, market);
  }

  /** With a `tag`, releases only the hold that carries it: a record shown for another order or wallet never clears this one. */
  releaseUnknownOutcome(wallet: WalletIdentity, market: string, tag?: string): void {
    const held = this.heldOrder(wallet, market);
    if (tag !== undefined && held && held.tag !== tag) return;
    this.unresolvedOrders.delete(`${wallet.address}:${market}`);
    removeHold(this.storage, wallet.address, market);
  }

  async cancelOrder(
    wallet: WalletIdentity,
    market: string,
    orderId: string,
  ): Promise<CancelResult> {
    return this.keyedPath(wallet, cancelRefusedWith, async (session, send) => {
      const binding = this.boundMarket(session, market);
      const expiresAtMs = this.expiresAtMs();
      const attempt = await send((live) =>
        cancelAttempt(live, expiresAtMs, () =>
          live.client.cancelOrder(binding.numericId, BigInt(orderId), DEFAULT_EXPIRY_SECONDS),
        ),
      );
      if (attempt.value.cancelled > 0) {
        await this.showViewNow(attempt.session);
        void this.relistExits(attempt.session, binding);
      }
      return attempt.value;
    });
  }

  /** Reads the account again now rather than whenever the subscription next pushes: after a cancel, so the margin an order frees is not left shown as held. */
  private async showViewNow(session: RollupSession): Promise<void> {
    try {
      this.emitState(session, await session.client.view());
    } catch {
      // The subscription still delivers the new view.
    }
  }

  async cancelAllInMarket(wallet: WalletIdentity, market: string): Promise<CancelResult> {
    return this.keyedPath(wallet, cancelRefusedWith, async (session, send) => {
      const binding = this.boundMarket(session, market);
      const expiresAtMs = this.expiresAtMs();
      const attempt = await send((live) =>
        cancelAttempt(live, expiresAtMs, () =>
          live.client.cancelAll(binding.numericId, DEFAULT_EXPIRY_SECONDS),
        ),
      );
      if (attempt.value.cancelled > 0) void this.relistExits(attempt.session, binding);
      return attempt.value;
    });
  }

  /** Which layout the exchange account says trading runs on now; unknown when it cannot be read. */
  async layoutOf(wallet: WalletIdentity): Promise<ExchangeLayout> {
    return this.withSession(wallet, freshLayout);
  }

  /** Whether the exchange runs the active layout, which is when take profit and stop loss exist. */
  async triggersAvailable(wallet: WalletIdentity): Promise<boolean> {
    return this.withSession(
      wallet,
      async (session) => session.triggersLive === true && !!session.client.setTrigger,
    );
  }

  async setTrigger(
    wallet: WalletIdentity,
    market: string,
    request: TriggerRequest,
  ): Promise<TriggerResult> {
    return this.keyedPath(wallet, refusedTrigger, async (session, send) => {
      const unavailable = this.triggerUnavailable(session, market);
      if (unavailable || !session.client.setTrigger) {
        return unavailable ?? refusedTrigger(TRIGGERS_NOT_LIVE_REASON);
      }
      const binding = this.boundMarket(session, market);
      let triggerPrice: bigint;
      let worstPrice: bigint;
      let size: bigint;
      try {
        triggerPrice = priceToChainAtoms(binding.units, request.price);
        worstPrice = priceToChainAtoms(binding.units, request.worstPrice);
        size = request.size === null ? 0n : sizeToLots(binding.units, request.size);
      } catch {
        return refusedTrigger(
          "That price or size is not a whole step of this market. Nothing was changed.",
        );
      }
      const secret = randomSecret();
      const expiresAtMs = this.expiresAtMs();
      // On the next layout the exits are read first: an edit replaces the
      // position's own exit of this kind in place, by the id the list shows,
      // and the others of this kind go once the edit holds.
      let ofKind: ListedExitFacts[] = [];
      if (session.next) {
        const listed = await this.listExitsOn(session, binding);
        if (listed === null) return refusedTrigger(EXITS_UNREAD_REASON);
        ofKind = listed.filter((exit) => exit.kind === request.kind);
        this.exitsChangedHere(session, binding, false);
      }
      const edited = session.client.replaceExit
        ? ofKind.find((exit) => !exit.fromOrder)
        : undefined;
      const others = ofKind.filter((exit) => exit !== edited);
      trackSecret(this.storage, wallet.address, market, secret, request.kind);
      const setNew = (live: RollupSession) =>
        triggerSenderOf(live, "setTrigger")(
          binding.numericId,
          {
            kind: TRIGGER_KIND_CODE[request.kind],
            triggerPrice,
            worstPrice,
            size,
            expiry: 0n,
            secret,
          },
          DEFAULT_EXPIRY_SECONDS,
        );
      const setOrReplace = async (live: RollupSession): Promise<OrderResult> => {
        const replace = live.client.replaceExit;
        if (!edited || !replace) return setNew(live);
        const spec = exitSpecOf({
          kind: request.kind,
          trigger: triggerPrice,
          worst: worstPrice,
          size,
          secret,
        });
        const replaced = await replace.call(
          live.client,
          binding.numericId,
          edited.handle,
          spec,
          DEFAULT_EXPIRY_SECONDS,
        );
        // The exit it edits went first (fired, or its position changed): set anew.
        return resultRefusalNumber(replaced) === NEXT_PROGRAM_ERROR.exitNotFound
          ? setNew(live)
          : replaced;
      };
      // With others of its kind to take back, the exits are read again once,
      // after the last of them, rather than after each call.
      const readAfter = others.length === 0 ? binding : null;
      let attempt: KeyedAttempt<TriggerResult> & { session: RollupSession };
      try {
        attempt = await send((live) =>
          this.sendTrigger(live, expiresAtMs, () => setOrReplace(live), readAfter),
        );
      } catch (error) {
        untrackSecret(this.storage, wallet.address, secret);
        throw error;
      }
      const result = whenTriggerSettles(attempt.value, (settled) => {
        if (settled.kind === "refused") {
          untrackSecret(this.storage, wallet.address, secret);
        } else {
          unpinTriggerSecrets(this.storage, wallet.address, market, request.kind, secret);
        }
      });
      if (others.length === 0) return result;
      return thenTrigger(result, (settled) =>
        settled.kind === "ok"
          ? this.retireOthers(wallet, attempt.session, binding, request.kind, others)
          : Promise.resolve(settled),
      );
    });
  }

  /**
   * After an edit on the next layout: removes the other exits of the same kind
   * the list showed, by their own handles, now that the edit holds, then reads
   * the exits once. One that could not be removed is named in a warning,
   * never left silently.
   */
  private async retireOthers(
    wallet: WalletIdentity,
    session: RollupSession,
    binding: MarketBinding,
    kind: TriggerKind,
    others: readonly ListedExitFacts[],
  ): Promise<TriggerResult> {
    const kept: TriggerResult = { kind: "ok", warning: earlierExitKept(kind) };
    let live = session;
    let result = kept;
    try {
      const handles = others.map((exit) => exit.handle);
      const removal = await this.removeExits(wallet, session, binding, kind, handles);
      live = removal.session;
      if (removal.left.length === 0) result = { kind: "ok" };
    } catch {
      // The warning stands: whatever was not seen to go may still be held.
    }
    await this.refreshTriggers(live, binding);
    return result;
  }

  /**
   * Removes the exits `handles` names, one by one, each by its own handle. One
   * the exchange no longer holds counts as removed. It stops at the first that
   * stays, and returns what stays with the refusal that kept it. Nothing is
   * read back here: the caller reads the exits once, after all of them.
   */
  private async removeExits(
    wallet: WalletIdentity,
    session: RollupSession,
    binding: MarketBinding,
    kind: TriggerKind,
    handles: readonly bigint[],
  ): Promise<{ left: bigint[]; refusal: TriggerResult | null; session: RollupSession }> {
    let live = session;
    const removed = new Set<bigint>();
    for (const [index, handle] of handles.entries()) {
      const expiresAtMs = this.expiresAtMs();
      const attempt = await this.sendKeyed(wallet, live, refusedTrigger, (current) =>
        this.sendTrigger(
          current,
          expiresAtMs,
          () =>
            withLanded(
              () => {
                current.next?.calls.aimCancel(binding.numericId, kind, handle);
                return triggerSenderOf(current, "cancelTrigger")(
                  binding.numericId,
                  TRIGGER_KIND_CODE[kind],
                  DEFAULT_EXPIRY_SECONDS,
                );
              },
              (result) => {
                const refused = resultRefusalNumber(result);
                if (refused === null || refused === NEXT_PROGRAM_ERROR.exitNotFound) {
                  removed.add(handle);
                }
              },
            ),
          null,
        ),
      );
      live = attempt.session;
      const outcome = await settledTrigger(attempt.value);
      if (!removed.has(handle)) {
        return {
          left: handles.slice(index),
          refusal: outcome.kind === "refused" ? outcome : refusedTrigger(EXIT_REFUSED_REASON),
          session: live,
        };
      }
    }
    return { left: [], refusal: null, session: live };
  }

  async cancelTrigger(
    wallet: WalletIdentity,
    market: string,
    kind: TriggerKind,
  ): Promise<TriggerResult> {
    return this.keyedPath(wallet, refusedTrigger, async (session, send) => {
      const unavailable = this.triggerUnavailable(session, market);
      if (unavailable || !session.client.cancelTrigger) {
        return unavailable ?? refusedTrigger(TRIGGERS_NOT_LIVE_REASON);
      }
      const binding = this.boundMarket(session, market);
      if (session.next) return this.removeListedExits(wallet, session, send, binding, kind);
      const expiresAtMs = this.expiresAtMs();
      const attempt = await send((live) =>
        this.sendTrigger(
          live,
          expiresAtMs,
          () =>
            triggerSenderOf(live, "cancelTrigger")(
              binding.numericId,
              TRIGGER_KIND_CODE[kind],
              DEFAULT_EXPIRY_SECONDS,
            ),
          binding,
        ),
      );
      return whenTriggerSettles(attempt.value, (settled) => {
        if (settled.kind === "ok") unpinTriggerSecrets(this.storage, wallet.address, market, kind);
      });
    });
  }

  /**
   * Removes every exit of `kind` the exchange lists for the position, read
   * first: each by its own handle, or all in one call when nothing else is
   * listed. A kind the list does not hold is already gone.
   */
  private async removeListedExits(
    wallet: WalletIdentity,
    session: RollupSession,
    send: KeyedSend<TriggerResult>,
    binding: MarketBinding,
    kind: TriggerKind,
  ): Promise<TriggerResult> {
    const listed = await this.listExitsOn(session, binding);
    if (listed === null) return refusedTrigger(EXITS_UNREAD_REASON);
    const ofKind = listed.filter((exit) => exit.kind === kind);
    const forgetSecrets = () =>
      unpinTriggerSecrets(this.storage, wallet.address, binding.marketId, kind);
    if (ofKind.length === 0) {
      await this.showViewNow(session);
      return { kind: "ok" };
    }
    this.exitsChangedHere(session, binding, false);
    const cancelExits = session.client.cancelExits;
    if (cancelExits && ofKind.length === listed.length) {
      const expiresAtMs = this.expiresAtMs();
      const attempt = await send((live) =>
        this.sendTrigger(
          live,
          expiresAtMs,
          () => cancelExits.call(live.client, binding.numericId, DEFAULT_EXPIRY_SECONDS),
          binding,
        ),
      );
      return whenTriggerSettles(attempt.value, (settled) => {
        if (settled.kind === "ok") forgetSecrets();
      });
    }
    const handles = ofKind.map((exit) => exit.handle);
    const removal = await this.removeExits(wallet, session, binding, kind, handles).catch(
      async (error: unknown) => {
        await this.refreshTriggers(session, binding);
        throw error;
      },
    );
    await this.refreshTriggers(removal.session, binding);
    if (removal.left.length > 0) return removal.refusal ?? refusedTrigger(EXIT_REFUSED_REASON);
    forgetSecrets();
    return { kind: "ok" };
  }

  /** The refusal to give when triggers cannot be used on this market now, or null when they can. */
  private triggerUnavailable(session: RollupSession, market: string): TriggerResult | null {
    if (session.triggersLive !== true) return refusedTrigger(TRIGGERS_NOT_LIVE_REASON);
    const binding = this.bindings(session).get(market);
    return binding?.isPerp === false ? refusedTrigger(TRIGGERS_PERPS_ONLY_REASON) : null;
  }

  /** One trigger instruction and what it came to; a trigger that ran has its market read again so the status shown is the exchange's. */
  private async sendTrigger(
    session: RollupSession,
    expiresAtMs: number,
    send: () => Promise<OrderResult>,
    readAfter: MarketBinding | null,
  ): Promise<KeyedAttempt<TriggerResult>> {
    const refresh = (live: RollupSession) =>
      readAfter ? this.refreshTriggers(live, readAfter) : Promise.resolve();
    try {
      const result = await send();
      session.saveKeyCheckpoint();
      const value = triggerToResult(result);
      if (value.kind === "ok") await refresh(session);
      return { value, refusal: resultRefusalNumber(result) };
    } catch (error) {
      const mapped = triggerErrorToResult(error, expiresAtMs);
      if (!mapped) throw error;
      const value =
        mapped.kind === "pending"
          ? {
              ...mapped,
              pending: {
                ...mapped.pending,
                settled: mapped.pending.settled.then(async (settled) => {
                  if (settled.kind === "ok") await refresh(session);
                  return settled;
                }),
              },
            }
          : mapped;
      return { value, refusal: refusalNumberOf(error) };
    }
  }

  /**
   * The market's exits listed on the next layout, then a `sync_view` for the
   * market, then the view read back: the one way the status of its triggers
   * reaches this device. The sync comes last, so the view shows orders again.
   */
  private async refreshTriggers(session: RollupSession, binding: MarketBinding): Promise<void> {
    if (this.away.has(session)) return;
    await this.listExitsOn(session, binding);
    try {
      await session.client.syncView(binding.numericId, DEFAULT_EXPIRY_SECONDS);
      session.saveKeyCheckpoint();
    } catch {
      // The read below shows whatever the view holds now.
    }
    try {
      const view = await session.client.view();
      await this.readNextView(session);
      this.emitState(session, view);
    } catch {
      // The subscription still delivers the new view.
    }
  }

  async setMarginMode(
    wallet: WalletIdentity,
    market: string,
    mode: "cross" | "isolated",
  ): Promise<MarginCallResult> {
    const isolating = mode === "isolated";
    return this.marginCall(wallet, market, isolating, (client, marketId) =>
      client.setMarginMode?.(marketId, isolating),
    );
  }

  /** Moves `amount` of the quote token into an isolated position's margin, or out of it when negative. */
  async moveIsolatedMargin(
    wallet: WalletIdentity,
    market: string,
    amount: string,
  ): Promise<MarginCallResult> {
    let atoms: bigint;
    try {
      atoms = amountToQuoteAtoms(amount);
    } catch {
      return marginRefused(MARGIN_AMOUNT_REASON);
    }
    if (atoms === 0n) return marginRefused(MARGIN_AMOUNT_REASON);
    return this.marginCall(wallet, market, false, (client, marketId) =>
      client.moveIsolated?.(marketId, atoms),
    );
  }

  /**
   * Moves `owed` into the market's isolated margin, only while the chain still
   * shows the market flat and owing exactly that.
   */
  async repayIsolatedDebt(
    wallet: WalletIdentity,
    market: string,
    owed: string,
  ): Promise<MarginCallResult> {
    const atoms = amountToQuoteAtoms(owed);
    return this.marginCall(
      wallet,
      market,
      false,
      (client, marketId) => client.moveIsolated?.(marketId, atoms),
      (session, binding) => this.checkStillOwes(session, binding, atoms),
    );
  }

  /**
   * Reads the market's bucket again and says why a repayment of `atoms` must not be sent; null while it still owes exactly that with no position.
   * An isolated market read back without its own cash sample has its old sample forgotten, and the debt counts as unread.
   */
  private async checkStillOwes(
    session: RollupSession,
    binding: MarketBinding,
    atoms: bigint,
  ): Promise<{ reason: string; refusal: number | null } | null> {
    const unread = (refusal: number | null) => ({ reason: DEBT_UNREAD_REASON, refusal });
    let read: NextViewRead;
    try {
      // The view carries one market's bucket cash: the one it last synced.
      const synced = await session.client.syncView(binding.numericId, DEFAULT_EXPIRY_SECONDS);
      session.saveKeyCheckpoint();
      const refusal = resultRefusalNumber(synced);
      if (refusal !== null || !session.next?.readView) return unread(refusal);
      read = await session.next.readView();
    } catch (error) {
      if (looksUnauthorized(error)) throw error;
      return unread(refusalNumberOf(error));
    }
    const { snapshot } = read.view;
    if (snapshot.marketId !== binding.numericId) return unread(null);
    this.keepNextRead(session, read);
    const cash = read.bucketCash?.marketId === binding.numericId ? read.bucketCash.cash : null;
    const flat = positionOn(snapshot.seat, binding.numericId).base === 0n;
    if (flat && cash === -atoms) return null;
    const unsampled = cash === null && heldIsolated(read, snapshot.seat, binding.numericId);
    if (unsampled) this.forgetBucketCash(session, binding.numericId);
    this.emitState(session, read.view);
    return unsampled ? unread(null) : { reason: DEBT_CHANGED_REASON, refusal: null };
  }

  private forgetBucketCash(session: RollupSession, marketId: number): void {
    this.nextReads.get(session.owner.publicKey.toBase58())?.bucketCash.delete(marketId);
  }

  /**
   * One margin call of the next layout, sent through the client's own call for
   * it, and what it came to; one that ran has its market read again. Only a call
   * that `isolates` (a switch into isolated margin) needs margin modes switched
   * on here. Money moved either way goes to the program, which alone knows
   * whether money in only repays a bucket's debt. A `blocked` answer stops the
   * call right before it is sent.
   */
  private marginCall(
    wallet: WalletIdentity,
    market: string,
    isolates: boolean,
    call: (client: TraderClientLike, marketId: number) => Promise<OrderResult & Timing> | undefined,
    blocked?: (
      session: RollupSession,
      binding: MarketBinding,
    ) => Promise<{ reason: string; refusal: number | null } | null>,
  ): Promise<MarginCallResult> {
    return this.keyedPath(wallet, marginRefused, async (_session, send) => {
      const attempt = await send(async (live) => {
        const binding = this.boundMarket(live, market);
        const block = await blocked?.(live, binding);
        if (block) return { value: marginRefused(block.reason), refusal: block.refusal };
        const { next } = live;
        const allowed = next && (!isolates || gateOpen(next.gates, NEXT_GATE.isolatedMargin));
        const sending = allowed ? (call(live.client, binding.numericId) ?? null) : null;
        if (!sending) return { value: marginRefused(MARGIN_NOT_HERE_REASON), refusal: null };
        try {
          const result = await sending;
          live.saveKeyCheckpoint();
          const refused = resultRefusalNumber(result);
          if (refused !== null) {
            const reason = describeMarginRefusal(refused) ?? MARGIN_REFUSED_REASON;
            return { value: marginRefused(reason), refusal: refused };
          }
          await this.refreshTriggers(live, binding);
          return { value: { ok: true as const }, refusal: null };
        } catch (error) {
          const mapped = triggerErrorToResult(error, this.now());
          if (!mapped) throw error;
          const number = refusalNumberOf(error);
          const worded = number === null ? null : describeMarginRefusal(number);
          const reason =
            mapped.kind === "refused" ? (worded ?? mapped.reason) : MARGIN_UNCERTAIN_REASON;
          return { value: marginRefused(reason), refusal: number };
        }
      });
      return attempt.value;
    });
  }

  /** A trigger confirmed gone no longer needs its secret kept past the cap. */
  private releaseGoneTriggerSecrets(
    address: string,
    report: TriggerStatus,
    bindings: Map<string, MarketBinding>,
  ): void {
    const binding = bindingByNumericId(bindings, report.marketId);
    if (!binding) return;
    for (const kind of ["takeProfit", "stopLoss"] as const) {
      if (report[kind].state === "gone") {
        unpinTriggerSecrets(this.storage, address, binding.marketId, kind);
      }
    }
  }

  /** Takes the report on triggers a view carries, once, and answers every market that still has a position and a report. */
  private triggersOf(
    address: string,
    view: View,
    bindings: Map<string, MarketBinding>,
    positions: Record<string, Position>,
  ): Record<string, TriggerStatuses> {
    const known = this.triggersByMarket.get(address) ?? new Map();
    this.triggersByMarket.set(address, known);
    const report = view.snapshot.triggerStatus;
    if (report) {
      const held = known.get(report.marketId);
      if (!held || view.resultsWritten > held.resultsWritten) {
        known.set(report.marketId, {
          statuses: triggerStatusesFrom(report, this.now()),
          resultsWritten: view.resultsWritten,
        });
        this.releaseGoneTriggerSecrets(address, report, bindings);
      }
    } else {
      const viewed = known.get(view.snapshot.marketId);
      if (viewed && view.resultsWritten > viewed.resultsWritten) {
        known.set(view.snapshot.marketId, {
          statuses: { ...viewed.statuses, stale: true },
          resultsWritten: view.resultsWritten,
        });
      }
    }
    const triggers: Record<string, TriggerStatuses> = {};
    for (const [numericId, entry] of [...known]) {
      const binding = bindingByNumericId(bindings, numericId);
      if (!binding || !positions[binding.marketId]) {
        known.delete(numericId);
        continue;
      }
      triggers[binding.marketId] = entry.statuses;
    }
    return triggers;
  }

  async transferBetweenBalances(
    wallet: WalletIdentity,
    toSpot: boolean,
    amount: string,
  ): Promise<TransferResult> {
    const withReason = (reason: string): TransferResult => ({ kind: "error", message: reason });
    return this.keyedPath(wallet, withReason, async (session, send) => {
      const spot = [...this.bindings(session).values()].find((binding) => !binding.isPerp);
      const quoteIndex = spot ? session.tokenIndexBySymbol.get(spot.quoteTokenSymbol) : undefined;
      if (!spot || quoteIndex === undefined) return withReason("No spot market to transfer into.");
      const expiresAtMs = this.expiresAtMs();
      const attempt = await send(async (live): Promise<KeyedAttempt<TransferResult>> => {
        try {
          const result = await live.client.transferBetweenBalances(
            !toSpot,
            quoteIndex,
            amountToQuoteAtoms(amount),
            DEFAULT_EXPIRY_SECONDS,
          );
          live.saveKeyCheckpoint();
          const refusal = resultRefusalNumber(result);
          return {
            value: refusal === null ? { kind: "ok" } : transferRefused(refusal, toSpot),
            refusal,
          };
        } catch (error) {
          const mapped = transferErrorToResult(error, expiresAtMs);
          const refusal = refusalNumberOf(error);
          const unmapped: TransferResult =
            refusal !== null
              ? transferRefused(refusal, toSpot)
              : {
                  kind: "error",
                  message: error instanceof Error ? error.message : TRANSFER_REFUSED_REASON,
                };
          return { value: mapped ?? unmapped, refusal };
        }
      });
      return attempt.value;
    });
  }

  /** Whether the view was refreshed: false when the sync did not go through, so the caller can ask again. A market this terminal does not trade has nothing to refresh and counts as done. */
  async syncMarket(wallet: WalletIdentity, market: string): Promise<boolean> {
    return this.withSession(wallet, async (session) => {
      if (this.away.has(session)) return false;
      const binding = this.bindings(session).get(market);
      if (!binding) return true;
      // On the next layout a sync shows no exit: they are listed first, and
      // the sync after puts the market's orders back in the view.
      const listed =
        !this.listsExits(session, binding) || (await this.listExitsOn(session, binding)) !== null;
      try {
        const result = await session.client.syncView(binding.numericId, DEFAULT_EXPIRY_SECONDS);
        session.saveKeyCheckpoint();
        return listed && resultRefusalNumber(result) === null;
      } catch {
        return false;
      }
    });
  }

  /**
   * The concrete evidence behind "nobody but the program can read the book"
   * (DESIGN.md section 1): reads this trader's own view account and
   * `market`'s book account straight from the rollup's query filter, with
   * no sign-in token on this connection - the same unsigned read any
   * visitor could make - and reports whether each came back empty. A
   * private account read by a non-member returns nothing, which is exactly
   * what this demonstrates. The book's address is not in `/v1/deployment`
   * (DESIGN.md: a book is "the program only" readable, so there is no
   * reason to publish it) but is a deterministic PDA of programId +
   * marketId, computed here, not read from anywhere.
   */
  async checkPrivacy(wallet: WalletIdentity, market: string): Promise<PrivacyCheck> {
    return this.withSession(wallet, async (session) => {
      const binding = this.boundMarket(session, market);
      const addresses = programAddresses(new PublicKey(session.deployment.programId));
      const anonymous = connectionTo(
        session.deployment.rollupRpcUrl,
        session.deployment.rollupWsUrl,
      );
      const viewAddress = addresses.view(session.owner.publicKey);
      const bookAddress = addresses.book(binding.numericId);
      const [viewOutcome, bookOutcome] = await Promise.all([
        readAccountUnsigned(anonymous, viewAddress),
        readAccountUnsigned(anonymous, bookAddress),
      ]);
      return {
        network: session.deployment.network,
        checkedAtMs: Date.now(),
        endpoint: session.deployment.rollupRpcUrl,
        view: { address: viewAddress.toBase58(), outcome: viewOutcome },
        book: { address: bookAddress.toBase58(), outcome: bookOutcome },
      };
    });
  }

  async fetchState(wallet: WalletIdentity): Promise<TraderState> {
    return this.withSession(wallet, (session) => Promise.resolve(this.mapView(session)));
  }

  subscribe(
    wallet: WalletIdentity,
    listener: StateListener,
    onError?: (error: Error) => void,
  ): () => void {
    const listeners = this.listeners.get(wallet.address) ?? new Set();
    this.listeners.set(wallet.address, listeners);
    listeners.add(listener);
    const errorListeners = this.errorListeners.get(wallet.address) ?? new Set();
    this.errorListeners.set(wallet.address, errorListeners);
    if (onError) errorListeners.add(onError);
    void this.ensureSession(wallet).catch((error: unknown) =>
      onError?.(error instanceof Error ? error : new Error(String(error))),
    );
    return () => {
      listeners.delete(listener);
      if (onError) errorListeners.delete(onError);
    };
  }

  /** A read that comes back older than a view already shown yields that newer view instead, so a slow read never rolls the account back. */
  private mapView(session: RollupSession): Promise<TraderState> {
    return this.currentView(session).then(async (view) => {
      await this.readNextView(session);
      const held = this.lastViews.get(session.owner.publicKey.toBase58());
      return held && held.view.resultsWritten > view.resultsWritten
        ? this.mapViewFrom(held.session, held.view)
        : this.mapViewFrom(session, view);
    });
  }

  /**
   * What only the next layout's view states (which slots are isolated, the
   * last-read market's bucket cash, positions beyond the view's own slots),
   * kept for the account. A read that fails keeps what was read before.
   */
  private async readNextView(session: RollupSession): Promise<void> {
    if (!session.next?.readView) return;
    try {
      this.keepNextRead(session, await session.next.readView());
    } catch {
      // The account's own figures still show; only the margin modes may be a read behind.
    }
  }

  private keepNextRead(session: RollupSession, read: NextViewRead): void {
    const address = session.owner.publicKey.toBase58();
    const bucketCash = new Map(this.nextReads.get(address)?.bucketCash);
    if (read.bucketCash) bucketCash.set(read.bucketCash.marketId, read.bucketCash.cash);
    this.nextReads.set(address, {
      isolatedMask: read.isolatedMask,
      pooledPositions: read.pooledPositions,
      bucketCash,
    });
  }

  /**
   * Each traded perpetual's margin mode as the seat stores it, once the view has
   * been read for them. The stored mode stands with margin modes switched off
   * too, since the program judges margin by it either way.
   */
  private marginModesOf(
    session: RollupSession,
    seat: View["snapshot"]["seat"],
    bindings: Map<string, MarketBinding>,
  ): Pick<TraderState, "marginModes" | "freeDirectSlots" | "exitsHeld" | "exitsChecking"> {
    const owner = session.owner.publicKey.toBase58();
    const read = this.nextReads.get(owner);
    if (!session.next || !read) return {};
    const counts = new Map<number, number>();
    const checking: Record<string, true> = {};
    const sizes = this.positionSizes.get(owner);
    for (const [numericId, listed] of this.listedExits.get(owner) ?? []) {
      const changedAtMs = sizes?.get(numericId)?.changedAtMs ?? 0;
      if (listed.readAtMs < changedAtMs) {
        if (!this.listingExits.has(`${owner}:${numericId}`)) continue;
        const binding = bindingByNumericId(bindings, numericId);
        if (binding) checking[binding.marketId] = true;
      }
      counts.set(numericId, listed.facts.length);
    }
    return {
      ...nextAccountFigures(read, counts, seat, bindings.values()),
      ...(Object.keys(checking).length > 0 ? { exitsChecking: checking } : {}),
    };
  }

  /**
   * Keeps when each position last changed size, as the views show it. One
   * that has just closed has its exits listed again when the last list held
   * any, since the exchange may have taken them with it.
   */
  private notePositionSizes(
    session: RollupSession,
    seat: View["snapshot"]["seat"],
    bindings: Map<string, MarketBinding>,
  ): void {
    const owner = session.owner.publicKey.toBase58();
    const sizes = this.positionSizes.get(owner) ?? new Map();
    this.positionSizes.set(owner, sizes);
    const listed = this.listedExits.get(owner);
    for (const binding of bindings.values()) {
      if (!binding.isPerp) continue;
      const { base } = positionOn(seat, binding.numericId);
      const last = sizes.get(binding.numericId);
      if (last?.base === base) continue;
      sizes.set(binding.numericId, { base, changedAtMs: last ? this.now() : 0 });
      this.noteExitFill(session, binding, base);
      const closed = last !== undefined && last.base !== 0n && base === 0n;
      if (closed && (listed?.get(binding.numericId)?.facts.length ?? 0) > 0) {
        void this.relistExits(session, binding);
      }
    }
  }

  /**
   * Called with each new list of a market's exits, before it is kept: the
   * exits the list before held and this one does not are kept as gone,
   * unless this page changed the exits or sent an order there in between,
   * since then they may have gone for that.
   */
  private watchExits(
    session: RollupSession,
    binding: MarketBinding,
    before: { facts: ListedExitFacts[]; readAtMs: number } | undefined,
    now: readonly ListedExitFacts[],
  ): void {
    const owner = session.owner.publicKey.toBase58();
    const key = `${owner}:${binding.numericId}`;
    const watch = this.exitWatch.get(key);
    const base = this.positionSizes.get(owner)?.get(binding.numericId)?.base ?? null;
    const gone =
      before && watch && !watch.changedHere && watch.baseAtList !== null
        ? before.facts.filter((exit) => !now.some((listed) => listed.handle === exit.handle))
        : [];
    const stillWatched = watch?.changedHere ? watch.gone : undefined;
    this.exitWatch.set(key, {
      baseAtList: base,
      changedHere: false,
      ...(gone.length > 0 && before && watch?.baseAtList != null
        ? { gone: { exits: gone, baseBefore: watch.baseAtList, heldAtMs: before.readAtMs } }
        : stillWatched
          ? { gone: stillWatched }
          : {}),
    });
    if (base !== null) this.noteExitFill(session, binding, base);
  }

  /**
   * This page is about to change the market's exits, or to send an order
   * there (`order`): what goes from the next list goes for that. An order can
   * shrink the position itself, so exits already gone are no longer watched.
   */
  private exitsChangedHere(session: RollupSession, binding: MarketBinding, order: boolean): void {
    const key = `${session.owner.publicKey.toBase58()}:${binding.numericId}`;
    const watch = this.exitWatch.get(key);
    if (!watch) return;
    this.exitWatch.set(key, {
      baseAtList: watch.baseAtList,
      changedHere: true,
      ...(watch.gone && !order ? { gone: watch.gone } : {}),
    });
  }

  /**
   * Records an exit as filled once the position, now `base` lots, is seen to
   * have shrunk since the list that still held it, by what one of the exits
   * gone would close: its size, or the whole position. Where the mark can be
   * read it must have reached that exit's price.
   */
  private noteExitFill(session: RollupSession, binding: MarketBinding, base: bigint): void {
    const owner = session.owner.publicKey.toBase58();
    const watch = this.exitWatch.get(`${owner}:${binding.numericId}`);
    const gone = watch?.gone;
    if (!watch || !gone) return;
    const { baseBefore } = gone;
    const sameSide = base === 0n || base > 0n === baseBefore > 0n;
    if (baseBefore === 0n || !sameSide || abs(base) >= abs(baseBefore)) return;
    delete watch.gone;
    const closedLots = abs(baseBefore) - abs(base);
    const fits = gone.exits.filter((exit) =>
      exit.lots === null
        ? base === 0n
        : exit.lots === closedLots || (base === 0n && exit.lots > closedLots),
    );
    const kind = this.firedKind(binding, fits, baseBefore > 0n);
    if (!kind) return;
    const filled = this.exitsFilled.get(owner) ?? [];
    this.exitsFilled.set(owner, [
      ...filled.slice(-(KEPT_EXIT_FILLS - 1)),
      {
        id: `${binding.marketId}:${gone.exits.map((exit) => exit.handle).join(",")}`,
        market: binding.marketId,
        kind,
        side: baseBefore > 0n ? "sell" : "buy",
        closed: lotsToSize(binding.units, closedLots, binding.sizeDecimals),
        heldAtMs: gone.heldAtMs,
      },
    ]);
  }

  /** Which kind of the exits that could have closed the position fired: the one whose price the mark has reached, or the only kind when the mark cannot be read. */
  private firedKind(
    binding: MarketBinding,
    exits: readonly ListedExitFacts[],
    long: boolean,
  ): TriggerKind | null {
    const mark = this.freshMarkAtoms(binding);
    const reached = (exit: ListedExitFacts) => {
      if (mark === null) return true;
      const above = exit.kind === "takeProfit" ? long : !long;
      return above ? mark >= exit.trigger : mark <= exit.trigger;
    };
    const kinds = new Set(exits.filter(reached).map((exit) => exit.kind));
    return kinds.size === 1 ? [...kinds][0] : null;
  }

  /** The market's mark in chain atoms while it is fresh, else null. */
  private freshMarkAtoms(binding: MarketBinding): bigint | null {
    const price = freshMarkOf(this.options.marketSettingsLookup(binding.marketId), this.now());
    if (price === null) return null;
    try {
      return priceToChainAtoms(binding.units, price);
    } catch {
      return null;
    }
  }

  /** Each position's exits as last listed, by market; a market the account no longer holds a position in shows none. */
  private exitsOf(
    address: string,
    bindings: Map<string, MarketBinding>,
    positions: Record<string, Position>,
  ): Pick<TraderState, "exits"> {
    const kept = this.listedExits.get(address);
    if (!kept) return {};
    const exits: Record<string, ListedExits> = {};
    for (const [numericId, listed] of kept) {
      const binding = bindingByNumericId(bindings, numericId);
      if (!binding || !positions[binding.marketId]) continue;
      exits[binding.marketId] = {
        exits: listed.facts.map((facts) => listedExitOf(facts, binding)),
        readAtMs: listed.readAtMs,
        ...(listed.stale ? { stale: true as const } : {}),
      };
    }
    return { exits };
  }

  async chainMarkets(wallet: WalletIdentity): Promise<ChainMarkets | null> {
    return this.withSession(wallet, async (session) => {
      const { next } = session;
      if (!next) return null;
      await next.refresh?.();
      let read = this.nextMarketsRead.get(session) ?? next.markets;
      try {
        read = (await next.readMarkets?.()) ?? read;
        this.nextMarketsRead.set(session, read);
      } catch {
        // The markets as last read stand until the next read.
      }
      const aheadMs = ((await this.clockOffsetSeconds(session)) ?? 0) * 1000;
      return chainMarketsOf(next, read, this.bindings(session), aheadMs);
    });
  }

  private mapViewFrom(session: RollupSession, view: View): TraderState {
    const address = session.owner.publicKey.toBase58();
    const held = this.lastViews.get(address);
    const newest = !held || view.resultsWritten >= held.view.resultsWritten;
    if (newest) this.lastViews.set(address, { session, view });
    if (!view.seatRecorded) return { ...this.emptyState(session), unseated: true };
    const bindings = this.bindings(session);
    const seat = view.snapshot.seat;
    if (newest && session.next) this.notePositionSizes(session, seat, bindings);

    const balances: Record<string, Balance> = {};
    for (const market of session.deployment.markets) {
      for (const token of [market.baseToken, market.quoteToken]) {
        if (!token || balances[token.symbol]) continue;
        const tokenIndex = session.tokenIndexBySymbol.get(token.symbol);
        const slot = tokenIndex !== undefined ? seat.spot[tokenIndex] : undefined;
        if (!slot) continue;
        const available = atomsToAmount(slot.available, token.decimals);
        const reserved = atomsToAmount(slot.locked, token.decimals);
        balances[token.symbol] = {
          asset: token.symbol,
          available,
          reserved,
          total: addDecimalStrings(available, reserved),
        };
      }
    }

    const positions: Record<string, Position> = {};
    const exposures: PerpExposure[] = [];
    const now = this.now();
    const nextRead = this.nextReads.get(address);
    let marksFreshUntilMs: number | null = null;
    let exposureUnreadable = false;
    for (const market of session.deployment.markets) {
      if (market.kind !== "perp") continue;
      const slot = positionOn(seat, market.marketId);
      const openBidLots = slot.openBidLots;
      const openAskLots = slot.openAskLots;
      const hasExposure = slot.base !== 0n || openBidLots !== 0n || openAskLots !== 0n;
      const isolated = heldIsolated(nextRead, seat, market.marketId);
      const binding = bindings.get(market.symbol);
      if (!binding) {
        // A slot that cannot be bound cannot be priced: with a position or
        // resting orders in it, the margin is unknown rather than guessed.
        if (hasExposure) {
          exposures.push(unreadableExposure(slot.base, slot.quote, openBidLots, openAskLots));
          exposureUnreadable = true;
        }
        continue;
      }
      const settings = this.options.marketSettingsLookup(binding.marketId);
      const freshMark = freshMarkOf(settings, now);
      if (
        hasExposure &&
        !isolated &&
        freshMark !== null &&
        settings?.markPriceUpdatedAtMs != null
      ) {
        const staleAtMs = settings.markPriceUpdatedAtMs + STALE_MARK_MS;
        marksFreshUntilMs =
          marksFreshUntilMs === null ? staleAtMs : Math.min(marksFreshUntilMs, staleAtMs);
      }
      exposures.push({
        baseLots: slot.base,
        quoteAtoms: slot.quote,
        openBidLots,
        openAskLots,
        sizePerLot: binding.units.sizePerLot,
        mark: freshMark,
        maxLeverage: settings?.maxLeverage ?? 0,
        imBps: session.limits?.get(market.marketId)?.imBps,
        isolated,
      });
      if (slot.base === 0n) continue;
      positions[binding.marketId] = {
        market: binding.marketId,
        size: lotsToSize(binding.units, slot.base, binding.sizeDecimals),
        sizeDecimals: binding.sizeDecimals,
        entryPrice: chainAtomsToPrice(
          binding.units,
          abs(slot.quote) / abs(slot.base),
          binding.priceDecimals,
        ),
        quote: quoteAtomsToAmount(slot.quote),
        maintenanceMarginBps: session.maintenanceMarginBps?.get(binding.numericId),
      };
    }

    // Every slot the account can carry exposure in counts, not only the markets
    // this terminal trades: one outside them leaves the margin unknown.
    const listedMarketIds = new Set(session.deployment.markets.map((market) => market.marketId));
    for (const slot of seat.positions) {
      if (listedMarketIds.has(slot.marketId)) continue;
      const { openBidLots, openAskLots } = slot;
      if (slot.base === 0n && openBidLots === 0n && openAskLots === 0n) continue;
      exposures.push(unreadableExposure(slot.base, slot.quote, openBidLots, openAskLots));
      exposureUnreadable = true;
    }
    // Positions the seat keeps beyond its own slots are not in the view at all.
    if ((nextRead?.pooledPositions ?? 0) > 0) {
      exposures.push(unreadableExposure(0n, 0n, 0n, 0n));
      exposureUnreadable = true;
    }

    const margin = summarizeMargin(seat.collateral, exposures);
    const collateral: Balance = {
      asset: quoteSymbolOf(session.deployment) ?? "",
      available: margin.kind === "known" ? quoteAtomsToAmount(margin.available) : "0",
      reserved: margin.kind === "known" ? quoteAtomsToAmount(margin.reserved) : "0",
      total: quoteAtomsToAmount(seat.collateral),
      ...(margin.kind === "unknown" ? { availableUnknown: true } : {}),
      ...(margin.kind === "known"
        ? {
            transferable: quoteAtomsToAmount(
              margin.available < seat.collateral ? margin.available : seat.collateral,
            ),
          }
        : {}),
      ...(margin.kind === "known" && marksFreshUntilMs !== null
        ? { availableValidUntilMs: marksFreshUntilMs }
        : {}),
    };

    const openOrders = this.restingOrders(address, view, bindings);
    const triggers = this.triggersOf(address, view, bindings, positions);

    return {
      trader: address,
      equity: margin.kind === "known" ? quoteAtomsToAmount(margin.equity) : null,
      balances,
      collateral,
      positions,
      openOrders,
      triggers,
      spotAssets: spotAssetsOf(session.deployment),
      ...(exposureUnreadable ? { exposureUnreadable: true } : {}),
      ...this.marginModesOf(session, seat, bindings),
      ...this.exitsOf(address, bindings, positions),
      ...(this.exitsFilled.has(address) ? { exitsFilled: this.exitsFilled.get(address) } : {}),
    };
  }

  /**
   * A view carries the order list of ONE market (`snapshot.marketId`, the
   * market the last instruction targeted), but every perp slot carries its
   * resting bid and ask lots. Orders last read for a perp market stay listed
   * only while those lots still match what was read, so an order that has
   * since filled or been cancelled elsewhere is dropped, never shown stale.
   * A spot market's orders show only while it is the snapshot market.
   */
  private restingOrders(
    address: string,
    view: View,
    bindings: Map<string, MarketBinding>,
  ): OpenOrder[] {
    const seen = this.restingByMarket.get(address) ?? new Map<number, RestingRead>();
    this.restingByMarket.set(address, seen);
    const { seat, orders, marketId } = view.snapshot;
    const snapshotBinding = bindingByNumericId(bindings, marketId);
    const mapOrders = (binding: MarketBinding): OpenOrder[] =>
      orders.map((order) => ({
        orderId: order.sequence.toString(),
        tag: "",
        market: binding.marketId,
        side: order.side === 0 ? "buy" : "sell",
        type: "limit",
        price: chainAtomsToPrice(binding.units, order.price, binding.priceDecimals),
        size: lotsToSize(binding.units, order.remaining, binding.sizeDecimals),
        remainingSize: lotsToSize(binding.units, order.remaining, binding.sizeDecimals),
        // The view's order record has no reduce-only flag; the venue keeps it off-view.
        reduceOnly: false,
        expiresAtMs: order.expiry > 0n ? Number(order.expiry) * 1000 : null,
      }));

    // A list of exits takes the place of the snapshot's orders, so a snapshot
    // with none while the slot still rests lots holds no order read: the
    // orders last read stand while those lots match.
    const snapshotSlot = snapshotBinding && positionOn(seat, snapshotBinding.numericId);
    const ordersRead =
      snapshotBinding?.isPerp === true &&
      (orders.length > 0 || (snapshotSlot?.openBidLots === 0n && snapshotSlot.openAskLots === 0n));
    if (ordersRead && snapshotSlot) {
      seen.set(snapshotBinding.numericId, {
        orders: mapOrders(snapshotBinding),
        bidLots: snapshotSlot.openBidLots,
        askLots: snapshotSlot.openAskLots,
      });
    }

    const listed: OpenOrder[] = [];
    for (const binding of bindings.values()) {
      if (!binding.isPerp) continue;
      const read = seen.get(binding.numericId);
      const slot = positionOn(seat, binding.numericId);
      const unchanged =
        read &&
        ((ordersRead && binding === snapshotBinding) ||
          (read.bidLots === slot.openBidLots && read.askLots === slot.openAskLots));
      if (!unchanged) {
        seen.delete(binding.numericId);
        continue;
      }
      listed.push(...read.orders);
    }
    if (snapshotBinding && !snapshotBinding.isPerp) listed.push(...mapOrders(snapshotBinding));
    return listed;
  }
}

/** Automatic sign-in has stopped because the exchange refused a freshly signed token; only the owner's "Sign in again" starts it. */
export class SessionRefusedError extends Error {
  constructor() {
    super("The exchange stopped accepting your sign-in. Sign in again to continue.");
    this.name = "SessionRefused";
  }
}

async function cancelAttempt(
  live: RollupSession,
  expiresAtMs: number,
  call: () => Promise<OrderResult>,
): Promise<KeyedAttempt<CancelResult>> {
  try {
    const result = await call();
    live.saveKeyCheckpoint();
    return { value: cancelToResult(result), refusal: resultRefusalNumber(result) };
  } catch (error) {
    const mapped = cancelErrorToResult(error, expiresAtMs);
    if (!mapped) throw error;
    return { value: mapped, refusal: refusalNumberOf(error) };
  }
}

const marginRefused = (reason: string): MarginCallResult => ({ ok: false, reason });

/** Which layout the exchange account says trading runs on, read again once the last read ages; unknown when it cannot be read. */
const freshLayout = async (session: RollupSession): Promise<ExchangeLayout> =>
  (await session.layout?.fresh()) ?? "unknown";

function refusedTrigger(reason: string): TriggerResult {
  return { kind: "refused", reason };
}

const TRANSFER_REFUSED_REASON = "The venue refused the transfer.";

/** A move between collateral and spot the program refused with `refusal`, in words. */
function transferRefused(refusal: number, toSpot: boolean): TransferResult {
  return {
    kind: "error",
    message: describeTransferRefusal(refusal, toSpot) ?? TRANSFER_REFUSED_REASON,
  };
}

/** `result` once it settles into what `then` makes of it; at once when it already has. */
function thenTrigger(
  result: TriggerResult,
  then: (settled: SettledTrigger) => Promise<TriggerResult>,
): TriggerResult | Promise<TriggerResult> {
  if (result.kind !== "pending") return then(result);
  return {
    ...result,
    pending: {
      ...result.pending,
      settled: result.pending.settled.then((next) => thenTrigger(next, then)),
    },
  };
}

/**
 * Runs one trigger call and hands what the exchange wrote to `landed`: at once,
 * or, when this device stopped waiting first, as soon as the late result comes.
 */
async function withLanded(
  call: () => Promise<OrderResult>,
  landed: (result: OrderResult) => void,
): Promise<OrderResult> {
  let result: OrderResult;
  try {
    result = await call();
  } catch (error) {
    if (error instanceof OutcomeUnknown) {
      error.settled.then(
        (late) => {
          if (late) landed(late);
        },
        () => {},
      );
    }
    throw error;
  }
  landed(result);
  return result;
}

function whenTriggerSettles(
  result: TriggerResult,
  onSettled: (settled: SettledTrigger) => void,
): TriggerResult {
  if (result.kind !== "pending") {
    onSettled(result);
    return result;
  }
  return {
    ...result,
    pending: {
      ...result.pending,
      settled: result.pending.settled.then((next) => whenTriggerSettles(next, onSettled)),
    },
  };
}

/** A slot with exposure that cannot be priced: no mark, so the account's margin is unknown rather than guessed. */
function unreadableExposure(
  baseLots: bigint,
  quoteAtoms: bigint,
  openBidLots: bigint,
  openAskLots: bigint,
): PerpExposure {
  return {
    baseLots,
    quoteAtoms,
    openBidLots,
    openAskLots,
    sizePerLot: 0n,
    mark: null,
    maxLeverage: 0,
  };
}

/** Whether the session could not be built because the owner turned down the sign-in message. */
function signInDeclined(error: unknown): boolean {
  return error instanceof SessionAuthError && isWalletDecline(error.cause);
}

/** A resting order's own expiry, in unix seconds of the rollup's clock; `rollupNowSeconds` is that clock now. */
function expiryFor(
  goodFor: NewOrderInput["goodFor"],
  rollupNowSeconds: number,
): bigint | undefined {
  if (!goodFor || goodFor === "untilCancelled") return undefined;
  return BigInt(rollupNowSeconds) + GOOD_FOR_SECONDS[goodFor];
}

/** A market's mark while it is fresh at `now`, else null. */
function freshMarkOf(settings: ReturnType<MarketSettingsLookup>, now: number): string | null {
  const price = settings?.markPrice;
  return price != null && !isStale(settings?.markPriceUpdatedAtMs, now, STALE_MARK_MS)
    ? price
    : null;
}

function spotAssetsOf(deployment: PublicDeployment): Record<string, SpotAssets> {
  const assets: Record<string, SpotAssets> = {};
  for (const market of deployment.markets) {
    if (!market.baseToken) continue;
    assets[market.symbol] = { base: market.baseToken.symbol, quote: market.quoteToken.symbol };
  }
  return assets;
}

/** What the exchange wrote for each exit an order carried, in the order carried. */
function carriedExitResults(placed: Extract<Placed, { outcome: "placed" }>): CarriedExitResult[] {
  return placed.view.results
    .filter(
      (entry) =>
        entry.clientOrderId === placed.clientOrderId && entry.kind === NEXT_RESULT_KIND.setTrigger,
    )
    .reverse()
    .map((entry) => {
      const refused = resultRefusalNumber(entry);
      if (refused !== null) {
        return { handle: null, refusal: describeProgramError(refused) ?? EXIT_REFUSED_REASON };
      }
      // A result that ran with no handle set no record: its share of what
      // the order filled came to no whole lot.
      const handle = exitHandleFrom(entry);
      return { handle, refusal: handle === null ? EXIT_COVERS_NO_LOT : null };
    });
}

/** An exit the exchange reported setting: the secret its fired order carries, and its handle. */
type HeldExit = { secret: Uint8Array; handle: bigint };

/** The exits the exchange holds of those carried; none when its results do not match them one for one. */
function heldExitsOf(
  carried: readonly NextExit[],
  written: readonly CarriedExitResult[],
): HeldExit[] {
  if (written.length !== carried.length) return [];
  return carried.flatMap((exit, index) => {
    const { handle, refusal } = written[index];
    return handle !== null && refusal === null ? [{ secret: exit.secret, handle }] : [];
  });
}

function atomsToAmount(atoms: bigint, decimals: number): string {
  const sixDecimalAtoms =
    decimals >= 6 ? atoms / 10n ** BigInt(decimals - 6) : atoms * 10n ** BigInt(6 - decimals);
  return quoteAtomsToAmount(sixDecimalAtoms);
}

function addDecimalStrings(a: string, b: string): string {
  const av = Number(a);
  const bv = Number(b);
  return Number.isFinite(av) && Number.isFinite(bv) ? (av + bv).toFixed(6) : a;
}
