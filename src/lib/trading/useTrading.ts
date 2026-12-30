"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ownerDataKeys } from "../wallet/index";
import { isMainnetBuild } from "../network";
import { userMessageLine } from "../userMessage";
import type { PublicDeployment } from "../rollup/deployment";
import { LAYOUT_FRESH_MS, type ExchangeLayout } from "../rollup/layout";
import type { MarginCalls } from "./chainAdapters";
import { NOT_AVAILABLE } from "./marginAdapter";
import { loadTrackedSecrets } from "../rollup/secretStore";
import { NO_OWN_FILL_SECRETS, ownFillSecrets, type OwnFillSecrets } from "../rollup/ownFills";
import { createTradingClient } from "./index";
import { createLatestReads } from "./latestRead";
import { createLimitsReads } from "./limitsRead";
import type { LimitsState } from "./uiRules";
import {
  hasExposureIn,
  MARGIN_REFRESH_STALE_RETRY_MS,
  markRepriceDelayMs,
  nextMarginRefreshDelayMs,
} from "./marginRefresh";
import { withoutOpenOutcome } from "./openCopy";
import type {
  AccountStatus,
  ChainMarkets,
  CancelResult,
  FundOutcome,
  MarketLimits,
  MarketSettingsLookup,
  NewOrderInput,
  OpenAccountOutcome,
  OrderKeyState,
  OwnerAuth,
  PlaceOrderResult,
  TraderState,
  TransferResult,
  TriggerKind,
  TriggerRequest,
  TriggerResult,
  WalletIdentity,
} from "./types";
import { ownerAuthResolved, readOwnerAuth, type OwnerAuthRead } from "./ownerAuthRead";

/** How long after a failed read of the deployment's owner auth the read is tried again. */
const OWNER_AUTH_RETRY_MS = 10_000;

const EMPTY_STATE: TraderState = {
  trader: "",
  equity: "0",
  balances: {},
  positions: {},
  openOrders: [],
};

/** Calls back with the ids of the markets that just got a newer live mark; returns the way to stop. Keep its identity stable. */
export type SubscribeNewerMarks = (onNewer: (marketIds: string[]) => void) => () => void;

export interface PlacedOrderOutcome {
  result: PlaceOrderResult;
  /** Click-to-acknowledgement, measured on this device with a monotonic clock. */
  clientDurationMs: number;
}

interface OwnerFlow {
  status: AccountStatus;
  opening: boolean;
  outcome: OpenAccountOutcome | null;
  keys: OrderKeyState | null;
  makersListed: ReadonlySet<string>;
  limits: ReadonlyMap<string, MarketLimits>;
  /** Whether the read of the market limits is running, done or failed. */
  limitsState: LimitsState;
  deployment: PublicDeployment | null;
  /** Automatic sign-in has stopped because the exchange refused a freshly signed token; the owner has to sign in again. */
  sessionStopped: boolean;
  /** The exchange runs the active layout, which is when take profit and stop loss exist. */
  triggersLive: boolean;
  /** Which layout the exchange account says trading runs on; unknown until read. */
  layout: ExchangeLayout;
  /** The traded markets as their own accounts state them; null where the layout states none, and until read. */
  chainMarkets: ChainMarkets | null;
}

/** The rollup's clock is read again this often; the client keeps a reading for 5 minutes. */
const CLOCK_REREAD_MS = 300_000;

/** A failed read of the market limits is tried again this often, this many times, while nothing else has changed. */
const LIMITS_RETRY_MS = 10_000;
const LIMITS_RETRY_ATTEMPTS = 6;

const NO_MARKETS: ReadonlySet<string> = new Set();
const NO_LIMITS: ReadonlyMap<string, MarketLimits> = new Map();
const NO_FLOW: OwnerFlow = {
  status: "unknown",
  opening: false,
  outcome: null,
  keys: null,
  makersListed: NO_MARKETS,
  limits: NO_LIMITS,
  limitsState: "loading",
  deployment: null,
  sessionStopped: false,
  triggersLive: false,
  layout: "unknown",
  chainMarkets: null,
};

interface AccountRead {
  state: TraderState | null;
  syncedAtMs: number | null;
  error: string | null;
}

/**
 * Whether this wallet has ever asked for its one-time grant, so a reload
 * never re-offers the test-funds grant to an account that already used it
 * and has since spent it down to zero.
 * Local to this browser: a wallet funded elsewhere first still sees the
 * button once, learns `alreadyFunded`, and is remembered here from then on.
 */
const grantUsedKey = ownerDataKeys.grantUsed;

function readGrantUsed(address: string | null): boolean {
  if (!address || typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(grantUsedKey(address)) === "1";
  } catch {
    return false;
  }
}

function writeGrantUsed(address: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(grantUsedKey(address), "1");
  } catch {
    // Best effort; worst case the button is offered again next reload.
  }
}

/**
 * One trading session: the selected trading client (dev or rollup), the
 * trader's live state, and this session's own-fill recognition state. Dev
 * mode recognises its own fills by a venue-assigned tag (`ownTags`); rollup
 * mode has no such tag and instead recomputes receipts from this session's
 * own order secrets (`rollupSecrets`, persisted per owner address so a
 * reload still recognises them - see `src/lib/rollup/secretStore.ts`).
 */
export function useTrading(
  wallet: WalletIdentity | null,
  marketSettingsLookup: MarketSettingsLookup,
  subscribeMarks?: SubscribeNewerMarks,
) {
  const client = useMemo(() => createTradingClient(marketSettingsLookup), [marketSettingsLookup]);
  // What was last read for each wallet, keyed by its address: a late
  // callback from a wallet no longer in view can only ever write its own
  // entry, never the current wallet's. `state` stays null until a first
  // successful read, so an account not read yet is never shown as an empty
  // one; `error` is set when it could not be read and cleared by the next
  // state. `syncedAtMs` is the one piece of truth the footer's sync status
  // reads: set every time this hook writes `state` from the venue.
  const [reads, setReads] = useState<Record<string, AccountRead>>({});
  const setStateSynced = useCallback((owner: string, next: TraderState) => {
    setReads((prev) => ({
      ...prev,
      [owner]: { state: next, syncedAtMs: Date.now(), error: null },
    }));
  }, []);
  /** A re-valuation of the state already held: it is not a read of the venue, so the sync time stays. */
  const setStateRepriced = useCallback((owner: string, next: TraderState) => {
    setReads((prev) =>
      prev[owner]?.state ? { ...prev, [owner]: { ...prev[owner], state: next } } : prev,
    );
  }, []);
  const setAccountError = useCallback((owner: string, message: string) => {
    setReads((prev) => ({
      ...prev,
      [owner]: {
        state: prev[owner]?.state ?? null,
        syncedAtMs: prev[owner]?.syncedAtMs ?? null,
        error: message,
      },
    }));
  }, []);
  const [ownTags, setOwnTags] = useState<ReadonlySet<string>>(new Set());
  const [rollupSecrets, setRollupSecrets] = useState<OwnFillSecrets>(NO_OWN_FILL_SECRETS);
  const [grantUsed, setGrantUsed] = useState(false);
  // A fact about the deployment, not the wallet: once the service says it
  // has no faucet, no wallet is offered test funds again, on this page or
  // after a reload (the client remembers it per deployment).
  const [noFaucet, setNoFaucet] = useState(false);
  // Also a fact about the deployment: read from its public description, with
  // no wallet involved. Null until it is known, so a withdrawal waits for it
  // rather than taking the transaction path on a deployment that takes
  // messages. Where the deployment does not say, the owner's consent is a
  // transaction, which the program still accepts. A read that FAILED is
  // `unknown`, never `transaction`: no new transfer starts until a read
  // succeeds, which is retried.
  const [ownerAuthAnswer, setOwnerAuthAnswer] = useState<OwnerAuthRead | null>(
    client.ownerAuth ? null : "transaction",
  );
  const [ownerAuthTry, setOwnerAuthTry] = useState(0);
  useEffect(() => {
    if (!client.ownerAuth) return;
    let active = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    void readOwnerAuth(() => client.ownerAuth!()).then((answer) => {
      if (!active) return;
      setOwnerAuthAnswer(answer);
      if (answer === "unknown") {
        retry = setTimeout(() => setOwnerAuthTry((count) => count + 1), OWNER_AUTH_RETRY_MS);
      }
    });
    return () => {
      active = false;
      if (retry) clearTimeout(retry);
    };
  }, [client, ownerAuthTry]);
  const ownerAuthKnown = ownerAuthResolved(ownerAuthAnswer);
  const ownerAuth: OwnerAuth = ownerAuthResolved(ownerAuthAnswer) ? ownerAuthAnswer : "transaction";
  const ownerAuthUnreadable = ownerAuthAnswer === "unknown";
  const ownTagsRef = useRef<Set<string>>(new Set());
  const rollupSecretsKeyRef = useRef<string | null>(null);
  const grantUsedKeyRef = useRef<string | null>(null);

  const walletKey = wallet ? wallet.address : null;
  if (walletKey !== grantUsedKeyRef.current) {
    grantUsedKeyRef.current = walletKey;
    setGrantUsed(readGrantUsed(walletKey));
  }

  const addOwnTag = useCallback((tag: string) => {
    if (!tag || ownTagsRef.current.has(tag)) return;
    ownTagsRef.current.add(tag);
    setOwnTags(new Set(ownTagsRef.current));
  }, []);

  function readRollupSecrets(): OwnFillSecrets {
    if (!wallet || client.mode !== "rollup" || typeof window === "undefined") {
      return NO_OWN_FILL_SECRETS;
    }
    return ownFillSecrets(loadTrackedSecrets(window.localStorage, wallet.address));
  }

  // Adjusting state during render (React's documented pattern for resetting
  // derived state when an input changes) rather than in an effect: this
  // store's writes all come from this hook's own callbacks below, which can
  // set state directly; only the "wallet identity changed" case needs to
  // reload it, and that is exactly what this key comparison catches.
  const rollupSecretsKey = wallet ? `${wallet.address}:${client.mode}` : null;
  if (rollupSecretsKey !== rollupSecretsKeyRef.current) {
    rollupSecretsKeyRef.current = rollupSecretsKey;
    setRollupSecrets(readRollupSecrets());
  }

  useEffect(() => {
    if (!wallet) return;
    const identity = wallet;
    let active = true;
    const unsubscribe = client.subscribe(
      identity,
      (next) => {
        if (!active) return;
        setStateSynced(identity.address, next);
        for (const order of next.openOrders) addOwnTag(order.tag);
      },
      (error) => {
        if (active) setAccountError(identity.address, userMessageLine(error));
      },
    );
    return () => {
      active = false;
      unsubscribe();
      // Wallet changed (cleared, switched) or this component is going away:
      // end the wallet's own live subscription and background refreshes,
      // never left running for a wallet no longer in view.
      client.closeWallet?.(identity);
    };
  }, [client, wallet, addOwnTag, setStateSynced, setAccountError]);

  useEffect(() => {
    if (!wallet || !client.knownNoFaucet) return;
    let current = true;
    client.knownNoFaucet().then(
      (known) => {
        if (current && known) setNoFaucet(true);
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [client, wallet]);

  // The owner's account and order keys, keyed by address like `reads`, so a
  // late answer for a wallet no longer in view writes only its own entry.
  const [flows, setFlows] = useState<Record<string, OwnerFlow>>({});
  const [statusReads] = useState(createLatestReads);
  const currentOwnerRef = useRef<string | null>(null);
  useEffect(() => {
    currentOwnerRef.current = wallet?.address ?? null;
  }, [wallet]);
  const patchFlow = useCallback((owner: string, patch: Partial<OwnerFlow>) => {
    setFlows((prev) => ({ ...prev, [owner]: { ...(prev[owner] ?? NO_FLOW), ...patch } }));
  }, []);

  // A disconnect or a switch to another wallet forgets the last open-account
  // answer for the wallet leaving, so coming back never shows a stale error.
  useEffect(() => {
    if (!walletKey) return;
    return () => setFlows((prev) => withoutOpenOutcome(prev, walletKey));
  }, [walletKey]);

  const [limitsReads] = useState(() => createLimitsReads((owner, view) => patchFlow(owner, view)));
  /**
   * Reads the market limits from the session as it stands now. What was known
   * is dropped first and again if the read fails, so limits from an earlier
   * session are never used while the current ones are unread.
   */
  const readLimits = useCallback(
    (identity: WalletIdentity, onFailed?: () => void) => {
      const read = client.marketLimits;
      if (!read) return;
      limitsReads.start(
        identity.address,
        () => read.call(client, identity),
        () => currentOwnerRef.current,
        onFailed,
      );
    },
    [client, limitsReads],
  );

  useEffect(() => {
    if (!wallet) return;
    let active = true;
    const stopKeys = client.subscribeOrderKeys?.(wallet, (keys) => {
      if (active) patchFlow(wallet.address, { keys });
    });
    const ticket = statusReads.begin(wallet.address);
    client.accountStatus?.(wallet).then(
      (status) => {
        if (active && statusReads.isCurrent(wallet.address, ticket, wallet.address)) {
          patchFlow(wallet.address, { status });
        }
      },
      () => {},
    );
    client.makersListedMarkets?.(wallet).then(
      (makersListed) => {
        if (active) patchFlow(wallet.address, { makersListed });
      },
      () => {},
    );
    readLimits(wallet);
    client.triggersAvailable?.(wallet).then(
      (triggersLive) => {
        if (active) patchFlow(wallet.address, { triggersLive });
      },
      () => {},
    );
    client.sessionDeployment?.(wallet).then(
      (deployment) => {
        if (active) patchFlow(wallet.address, { deployment });
      },
      () => {},
    );
    const stopWatchingSession = client.subscribeSessionStopped?.(wallet, (sessionStopped) => {
      if (active) patchFlow(wallet.address, { sessionStopped });
    });
    // A new session (a token refused and replaced, or the owner signing in
    // again) may sit over different chain limits: drop them and read again.
    const stopWatchingGenerations = client.subscribeSessionGeneration?.(wallet, () => {
      if (active) readLimits(wallet);
    });
    return () => {
      active = false;
      stopKeys?.();
      stopWatchingSession?.();
      stopWatchingGenerations?.();
    };
  }, [client, wallet, patchFlow, statusReads, readLimits]);

  // The exchange's layout is read when the wallet connects and then as often
  // as a read stays fresh, so a pause for an upgrade shows while it lasts.
  useEffect(() => {
    if (!wallet || !client.layoutOf) return;
    const readLayout = client.layoutOf.bind(client);
    let active = true;
    const readMarkets = client.chainMarkets?.bind(client);
    const refresh = () =>
      readLayout(wallet)
        .then(async (layout) => ({
          layout,
          chainMarkets: layout === "next" && readMarkets ? await readMarkets(wallet) : null,
        }))
        .then(
          (read) => {
            if (active) patchFlow(wallet.address, read);
          },
          () => {},
        );
    void refresh();
    const timer = setInterval(() => void refresh(), LAYOUT_FRESH_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [client, wallet, patchFlow]);

  // A read of the market limits that failed is tried again, and each new
  // attempt builds on the session as it stands then, so one replaced since
  // (a new sign-in) gets its own try. Orders wait for it meanwhile.
  const limitsState = (wallet ? flows[wallet.address] : undefined)?.limitsState ?? "loading";
  const limitsFailures = useRef(0);
  const [limitsRetry, setLimitsRetry] = useState(0);
  useEffect(() => {
    if (limitsState === "ready") limitsFailures.current = 0;
    if (limitsState !== "failed") return;
    if (!wallet || limitsFailures.current >= LIMITS_RETRY_ATTEMPTS) return;
    const timer = setTimeout(() => {
      limitsFailures.current += 1;
      readLimits(wallet, () => setLimitsRetry((count) => count + 1));
    }, LIMITS_RETRY_MS);
    return () => clearTimeout(timer);
  }, [limitsState, limitsRetry, wallet, readLimits]);

  /** Runs the account check again, and with it the sign-in and key setup a failed attempt left undone. */
  const recheckAccount = useCallback(
    async (options?: { fresh?: boolean }): Promise<void> => {
      if (!wallet || !client.accountStatus) return;
      const owner = wallet.address;
      const ticket = statusReads.begin(owner);
      const status = await client
        .accountStatus(wallet, options)
        .catch((): AccountStatus => "unknown");
      if (!statusReads.isCurrent(owner, ticket, currentOwnerRef.current)) return;
      patchFlow(owner, { status });
      // A failed check says the session could not be built; reading the markets
      // would build another and could prompt the wallet again unasked.
      if (status === "unknown" || status === "declined") return;
      client.makersListedMarkets?.(wallet).then(
        (makersListed) => {
          if (currentOwnerRef.current === owner) patchFlow(owner, { makersListed });
        },
        () => {},
      );
      readLimits(wallet);
      client.triggersAvailable?.(wallet).then(
        (triggersLive) => {
          if (currentOwnerRef.current === owner) patchFlow(owner, { triggersLive });
        },
        () => {},
      );
      client.sessionDeployment?.(wallet).then(
        (deployment) => {
          if (currentOwnerRef.current === owner) patchFlow(owner, { deployment });
        },
        () => {},
      );
    },
    [client, wallet, patchFlow, statusReads, readLimits],
  );

  // The page itself unloading (close, refresh, navigate away) does not
  // always run the effect cleanup above in time; this ends the same
  // subscription from the one event guaranteed to fire first.
  useEffect(() => {
    if (!wallet || typeof window === "undefined") return;
    const identity = wallet;
    const onUnload = () => client.closeWallet?.(identity);
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [client, wallet]);

  // The rollup's clock against this device's, which decides when a resting
  // order has expired. Null until it has been read; read again now and then.
  const [clockOffsets, setClockOffsets] = useState<Record<string, number>>({});
  useEffect(() => {
    if (!wallet || !client.clockOffsetMs) return;
    const identity = wallet;
    const read = client.clockOffsetMs.bind(client);
    let active = true;
    const refresh = () => {
      read(identity).then(
        (offsetMs) => {
          if (active && offsetMs !== null) {
            setClockOffsets((prev) => ({ ...prev, [identity.address]: offsetMs }));
          }
        },
        () => {},
      );
    };
    refresh();
    const timer = setInterval(refresh, CLOCK_REREAD_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [client, wallet]);
  const clockOffsetMs = wallet ? (clockOffsets[wallet.address] ?? null) : null;
  /** The rollup's clock read afresh, or null when it cannot be read. */
  const rollupNowMs = useCallback(async (): Promise<number | null> => {
    if (!wallet || !client.rollupNowMs) return null;
    try {
      return await client.rollupNowMs(wallet);
    } catch {
      return null;
    }
  }, [client, wallet]);

  const flow = (wallet ? flows[wallet.address] : undefined) ?? NO_FLOW;
  // While trading is on another device, or being moved here, nothing can be
  // confirmed on this one: the account reads as not loaded, never as the last
  // positions this device saw.
  const accountHidden =
    flow.keys?.stage === "elsewhere" ||
    flow.keys?.stage === "moved" ||
    flow.keys?.stage === "installing";
  const currentRead = wallet && !accountHidden ? reads[wallet.address] : undefined;
  const effectiveState = currentRead?.state ?? EMPTY_STATE;
  const effectiveLastSyncedAtMs = currentRead?.syncedAtMs ?? null;

  // The collateral's available figure is priced from marks that go stale
  // (the UI treats it as unknown from then on), and the venue pushes a view
  // only when the seat changes. Re-reading just after that moment prices it
  // again from the marks as they are now.
  const marginValidUntilMs = effectiveState.collateral?.availableValidUntilMs;
  const { sessionStopped } = flow;
  useEffect(() => {
    if (!wallet || marginValidUntilMs === undefined || sessionStopped) return;
    let active = true;
    let refresh: ReturnType<typeof setTimeout> | undefined;
    const arm = (lastReadAtMs: number | null) => {
      const delay = nextMarginRefreshDelayMs(marginValidUntilMs, Date.now(), lastReadAtMs);
      refresh = setTimeout(() => {
        const readAtMs = Date.now();
        client.fetchState(wallet).then(
          (next) => {
            if (!active) return;
            setStateSynced(wallet.address, next);
            const nextValidUntilMs = next.collateral?.availableValidUntilMs;
            if (nextValidUntilMs === undefined || nextValidUntilMs <= marginValidUntilMs) {
              arm(readAtMs);
            }
          },
          () => {
            if (active) arm(readAtMs);
          },
        );
      }, delay);
    };
    arm(null);
    return () => {
      active = false;
      clearTimeout(refresh);
    };
  }, [client, wallet, marginValidUntilMs, sessionStopped, setStateSynced]);

  // The scheduled re-read above is a backstop that belongs to a known
  // figure. While the figure is unknown it is not running, so this keeps
  // trying: re-value from the last view first, read the venue if that still
  // cannot price it.
  // Exposure in a market this terminal cannot read keeps the figure unknown
  // however often it is read, so that case does not poll.
  const figureUnknown =
    effectiveState.collateral?.availableUnknown === true &&
    effectiveState.exposureUnreadable !== true;
  useEffect(() => {
    if (!wallet || !figureUnknown || sessionStopped) return;
    let active = true;
    let reading = false;
    const retry = setInterval(() => {
      const repriced = client.repriceState?.(wallet);
      if (repriced && repriced.collateral?.availableUnknown !== true) {
        setStateRepriced(wallet.address, repriced);
        return;
      }
      if (reading) return;
      reading = true;
      client.fetchState(wallet).then(
        (next) => {
          reading = false;
          if (active) setStateSynced(wallet.address, next);
        },
        () => {
          reading = false;
        },
      );
    }, MARGIN_REFRESH_STALE_RETRY_MS);
    return () => {
      active = false;
      clearInterval(retry);
    };
  }, [client, wallet, figureUnknown, sessionStopped, setStateSynced, setStateRepriced]);

  /** The owner's own action once automatic sign-in has stopped: signs in once more. */
  const signInAgain = useCallback(async (): Promise<void> => {
    if (!wallet || !client.signInAgain) return;
    await client.signInAgain(wallet);
    void recheckAccount();
  }, [client, wallet, recheckAccount]);

  /** The owner's press of Move trading here; a no-op without a wallet or a client that has order keys to move. */
  const moveTradingHere = useCallback(async (): Promise<void> => {
    if (!wallet || !client.moveTradingHere) return;
    await client.moveTradingHere(wallet);
  }, [client, wallet]);

  // A newer live mark for a market the account has exposure in re-values it
  // from the last view held, with no read: the available figure then moves
  // with the mark the order form sizes from. Bursts are coalesced and spaced.
  const exposureRef = useRef<Pick<TraderState, "positions" | "openOrders">>(EMPTY_STATE);
  useEffect(() => {
    exposureRef.current = effectiveState;
  }, [effectiveState]);
  useEffect(() => {
    if (!wallet || !subscribeMarks) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastRepricedAtMs: number | null = null;
    const stop = subscribeMarks((marketIds) => {
      if (timer !== undefined || !hasExposureIn(exposureRef.current, marketIds)) return;
      timer = setTimeout(
        () => {
          timer = undefined;
          lastRepricedAtMs = Date.now();
          const repriced = client.repriceState?.(wallet);
          if (repriced) setStateRepriced(wallet.address, repriced);
        },
        markRepriceDelayMs(Date.now(), lastRepricedAtMs),
      );
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [client, wallet, subscribeMarks, setStateRepriced]);

  const openAccount = useCallback(
    async (invite?: string): Promise<OpenAccountOutcome> => {
      if (!wallet)
        return {
          kind: "notSent",
          reason: "No wallet is connected.",
          failure: "wallet_unavailable",
        };
      patchFlow(wallet.address, { opening: true });
      let outcome: OpenAccountOutcome;
      try {
        outcome = await client.openAccount(wallet, invite);
      } catch (error) {
        outcome = { kind: "notSent", reason: userMessageLine(error) };
      }
      const nowOpen = outcome.kind === "opened" || outcome.kind === "alreadyOpen";
      if (nowOpen) statusReads.begin(wallet.address);
      patchFlow(wallet.address, {
        opening: false,
        outcome,
        ...(nowOpen ? { status: "open" as const } : {}),
      });
      return outcome;
    },
    [client, wallet, patchFlow, statusReads],
  );

  const rollupReader = useMemo(() => {
    const read = client.rollupReader?.bind(client);
    return wallet && read ? () => read(wallet) : null;
  }, [client, wallet]);

  const confirmSeat = useMemo(() => {
    const confirm = client.confirmSeat?.bind(client);
    return wallet && confirm ? () => confirm(wallet) : null;
  }, [client, wallet]);

  const withdrawByKey = useMemo(() => {
    const withdraw = client.withdrawByKey?.bind(client);
    return wallet && withdraw && ownerAuth === "message"
      ? (atoms: bigint, onSigned?: (raw: Uint8Array) => Promise<void>) =>
          withdraw(wallet, atoms, onSigned)
      : null;
  }, [client, wallet, ownerAuth]);

  const fund = useCallback(async (): Promise<FundOutcome> => {
    if (!wallet) return { kind: "error", message: "No wallet to fund" };
    const outcome = await client.fund(wallet);
    if (outcome.kind === "granted" || outcome.kind === "alreadyFunded") {
      writeGrantUsed(wallet.address);
      setGrantUsed(true);
    }
    if (outcome.kind === "noFaucet") setNoFaucet(true);
    return outcome;
  }, [client, wallet]);

  const placeOrder = useCallback(
    async (draft: NewOrderInput): Promise<PlacedOrderOutcome> => {
      if (!wallet) throw new Error("No wallet to trade with");
      const clickedAt = performance.now();
      const result = await client.placeOrder(wallet, draft);
      // Rollup mode reports exactly when its result was read from the view
      // (performance.now(), the same clock as clickedAt), which is more
      // precise than timing the whole call from out here: that would also
      // count this function's own promise-resolution overhead.
      const clientDurationMs =
        result.resultAtMs !== undefined
          ? result.resultAtMs - clickedAt
          : performance.now() - clickedAt;
      addOwnTag(result.tag);
      setRollupSecrets(readRollupSecrets());
      void client.makersListedMarkets?.(wallet).then(
        (makersListed) => patchFlow(wallet.address, { makersListed }),
        () => {},
      );
      // Rollup mode pushes the state an order leaves behind with the result
      // itself; dev mode only polls, so it is asked once, without waiting.
      if (client.mode === "dev") {
        void client.fetchState(wallet).then(
          (next) => setStateSynced(wallet.address, next),
          () => {},
        );
      }
      return { result, clientDurationMs };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- readRollupSecrets closes over wallet/client, already deps
    [client, wallet, addOwnTag, setStateSynced, patchFlow],
  );

  const releaseUnknownOutcome = useCallback(
    (market: string, tag?: string) => {
      if (wallet) client.releaseUnknownOutcome?.(wallet, market, tag);
    },
    [client, wallet],
  );

  const readUnknownOutcome = useCallback(
    async (market: string) => {
      if (!wallet || !client.readUnknownOutcome) return null;
      return client.readUnknownOutcome(wallet, market);
    },
    [client, wallet],
  );

  const cancelAllInMarket = useCallback(
    async (market: string): Promise<CancelResult> => {
      if (!wallet) throw new Error("No wallet to cancel for");
      return client.cancelAllInMarket(wallet, market);
    },
    [client, wallet],
  );

  /** Whether the market's view was refreshed; false when it was not and should be tried again. */
  const syncMarket = useCallback(
    async (market: string): Promise<boolean> => {
      if (!wallet || !client.syncMarket) return true;
      try {
        return await client.syncMarket(wallet, market);
      } catch {
        return false;
      }
    },
    [client, wallet],
  );

  const cancelOrder = useCallback(
    async (market: string, orderId: string): Promise<CancelResult> => {
      if (!wallet) throw new Error("No wallet to cancel for");
      if (!client.cancelOrder) throw new Error("Per-order cancel is not available");
      return client.cancelOrder(wallet, market, orderId);
    },
    [client, wallet],
  );

  const setTrigger = useCallback(
    async (market: string, request: TriggerRequest): Promise<TriggerResult> => {
      if (!wallet || !client.setTrigger)
        throw new Error("Take profit and stop loss are not available");
      const result = await client.setTrigger(wallet, market, request);
      setRollupSecrets(readRollupSecrets());
      return result;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- readRollupSecrets closes over wallet/client, already deps
    [client, wallet],
  );

  const cancelTrigger = useCallback(
    async (market: string, kind: TriggerKind): Promise<TriggerResult> => {
      if (!wallet || !client.cancelTrigger)
        throw new Error("Take profit and stop loss are not available");
      return client.cancelTrigger(wallet, market, kind);
    },
    [client, wallet],
  );

  const marginCalls = useMemo<MarginCalls>(() => {
    const unavailable = async () => NOT_AVAILABLE;
    if (!wallet) {
      return {
        setMarginMode: unavailable,
        moveIsolatedMargin: unavailable,
        repayIsolatedDebt: unavailable,
      };
    }
    return {
      repayIsolatedDebt: (market, owed) =>
        client.repayIsolatedDebt?.(wallet, market, owed) ?? unavailable(),
      setMarginMode: (market, mode) =>
        client.setMarginMode?.(wallet, market, mode) ?? unavailable(),
      moveIsolatedMargin: (market, amount) =>
        client.moveIsolatedMargin?.(wallet, market, amount) ?? unavailable(),
    };
  }, [client, wallet]);

  const checkPrivacy = useCallback(
    async (market: string) => {
      if (!wallet || !client.checkPrivacy) return null;
      return client.checkPrivacy(wallet, market);
    },
    [client, wallet],
  );

  const transferBetweenBalances = useCallback(
    async (toSpot: boolean, amount: string): Promise<TransferResult> => {
      if (!wallet) return { kind: "error", message: "No wallet to transfer for" };
      if (!client.transferBetweenBalances) {
        return { kind: "error", message: "Transfer is not available in this mode" };
      }
      const result = await client.transferBetweenBalances(wallet, toSpot, amount);
      if (result.kind === "ok") {
        const next = await client.fetchState(wallet);
        setStateSynced(wallet.address, next);
      }
      return result;
    },
    [client, wallet, setStateSynced],
  );

  return {
    client,
    state: effectiveState,
    accountError: currentRead?.error ?? null,
    accountLoaded: !!currentRead?.state,
    lastSyncedAtMs: effectiveLastSyncedAtMs,
    ownTags,
    rollupSecrets: rollupSecrets.secrets,
    /** Which of `rollupSecrets` a take profit or stop loss fires with, by secret (hex). */
    rollupExitKinds: rollupSecrets.exitKinds,
    grantUsed,
    noFaucet,
    /** Mainnet: the connected owner has no account yet and opens it through the invite list, by address or with an invite code. */
    needsInvite: isMainnetBuild() && flow.status === "absent",
    // Only a successful account read for this owner moves this off "unknown":
    // state on the stream may be a placeholder for an account never seen.
    accountStatus: flow.status,
    /** True from the moment the open request starts until it is settled. */
    opening: flow.opening,
    /** What the last attempt to open the account came to; null before any. */
    openOutcome: flow.outcome,
    openAccount,
    recheckAccount,
    /** Reads the rollup as the owner; null in dev mode and with no wallet. */
    rollupReader,
    /** Asks the exchange whether the account holds a seat right now; null in dev mode and with no wallet. */
    confirmSeat,
    /** How the owner consents to account actions here: "message" only where the deployment says so. */
    ownerAuth,
    /** False while the deployment's `ownerAuth` is still being read, or when the read failed; no new transfer starts until it is known. */
    ownerAuthKnown,
    /** True when the read failed and is being retried. */
    ownerAuthUnreadable,
    /** Withdraws free collateral by an order key, with no wallet signature; null unless the deployment takes signed messages. */
    withdrawByKey,
    /** Where the order keys stand on this device (on another device, moved, installing, ready); null until known. */
    orderKeys: flow.keys,
    /** Replaces the account's order keys with this device's, after the owner's press; a no-op without a wallet. */
    moveTradingHere,
    /** Symbols of the markets where only listed makers may rest orders; a Limit there is sent as immediate-or-cancel. */
    makersListed: flow.makersListed,
    /** Each market's trading limits as its account states them, by symbol; empty until the session has read them. */
    marketLimits: flow.limits,
    /** Whether the market limits are still being read, were read, or could not be; mainnet orders wait for "ready". */
    marketLimitsState: flow.limitsState,
    /** How far the rollup's clock runs ahead of this device's, in milliseconds; null until it has been read. */
    clockOffsetMs,
    rollupNowMs,
    /** True once the exchange refused a freshly signed token: nothing signs in on its own until `signInAgain`. */
    sessionStopped: flow.sessionStopped,
    /** Which layout the exchange runs: current, next, moving (trading paused for an upgrade) or unknown. */
    layout: flow.layout,
    /** The traded markets' sessions, funding and caps as the exchange's own accounts state them; null where it states none. */
    chainMarkets: flow.chainMarkets,
    /** The margin mode change and the isolated margin move, as the exchange takes them; each says it is not available where it is not. */
    marginCalls,
    signInAgain,
    /** The deployment this wallet's session was built against; null until it is. */
    sessionDeployment: flow.deployment,
    fund,
    placeOrder,
    releaseUnknownOutcome,
    readUnknownOutcome,
    cancelAllInMarket,
    syncMarket,
    cancelOrder: client.cancelOrder ? cancelOrder : null,
    /** Whether take profit and stop loss can be used: the client has them and the exchange runs the layout they need. */
    triggersLive: flow.triggersLive && !!client.setTrigger && !!client.cancelTrigger,
    setTrigger,
    cancelTrigger,
    transferBetweenBalances: client.transferBetweenBalances ? transferBetweenBalances : null,
    checkPrivacy: client.checkPrivacy ? checkPrivacy : null,
  };
}
