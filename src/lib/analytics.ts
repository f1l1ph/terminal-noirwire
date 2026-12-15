declare global {
  interface Window {
    umami?: {
      track: (eventName: string, eventData?: Record<string, unknown>) => void;
    };
  }
}

export const SETUP_STEPS = ["connect", "verify", "open", "keys", "deposit"] as const;
export type SetupStepId = (typeof SETUP_STEPS)[number];

export const FAILURE_REASONS = [
  "wallet_declined",
  "wallet_unavailable",
  "network_unreachable",
  "request_timeout",
  "server_refused",
  "invite_required",
  "rate_limited",
  "daily_cap",
  "key_storage_unavailable",
  "wallet_changed_tx",
  "other",
] as const;
export type FailureReason = (typeof FAILURE_REASONS)[number];

export const WALLET_TX_RULES = [
  "fee_payer",
  "blockhash",
  "signers",
  "account_flags",
  "unknown_program",
  "instruction_changed",
  "limit_over_cap",
  "price_over_cap",
  "assertion_names_fee_payer",
  "unparsable",
  "owner_signature",
  "other_signature",
  "same_object",
] as const;
export type WalletTxRule = (typeof WALLET_TX_RULES)[number];

export const DEPOSIT_REFUSALS = [
  "priority_fee",
  "compute_limit",
  "simulation",
  "amount_or_fee",
  "key_limit",
  "sponsor_unavailable",
  "rate_limited",
  "other",
] as const;
export type DepositRefusal = (typeof DEPOSIT_REFUSALS)[number];

const WALLET_TX_CHAINS = ["mainnet", "rollup"] as const;
const WALLET_TX_ADDED = ["0", "1", "2", "3", "4_plus", "removed"] as const;
export type WalletTxAdded = (typeof WALLET_TX_ADDED)[number];
const WALLET_TX_LIGHTHOUSE = ["yes", "no"] as const;
export type WalletTxLighthouse = (typeof WALLET_TX_LIGHTHOUSE)[number];
const WALLET_TX_LIMITS = [
  "unchanged",
  "none",
  "up_to_50k",
  "50k_to_100k",
  "100k_to_200k",
  "over_200k",
] as const;
export type WalletTxLimit = (typeof WALLET_TX_LIMITS)[number];

export const WALLET_KINDS = [
  "phantom",
  "solflare",
  "backpack",
  "jupiter",
  "okx",
  "coinbase",
  "trust",
  "magic_eden",
  "glow",
  "other",
] as const;
export type WalletKind = (typeof WALLET_KINDS)[number];

const NAMED_WALLET_PATTERNS = WALLET_KINDS.filter((kind) => kind !== "other").map(
  (kind) => [new RegExp(`^${kind.replace("_", " ")}\\b`), kind] as const,
);

/** The wallet a Wallet Standard name stands for, as a closed list: any wallet not listed is "other", and the name itself is never sent. */
export function walletKindOf(name: string | null | undefined): WalletKind {
  const lowered = (name ?? "").trim().toLowerCase();
  return NAMED_WALLET_PATTERNS.find(([pattern]) => pattern.test(lowered))?.[1] ?? "other";
}

export const TOOK_BUCKETS = ["under_5s", "5_30s", "30_120s", "over_120s"] as const;
export type TookBucket = (typeof TOOK_BUCKETS)[number];

export const ORDER_BLOCK_REASONS = [
  "limits_loading",
  "limits_failed",
  "paused",
  "exposure_unreadable",
  "no_funds",
  "stale_price",
  "closing_only",
  "waiting_for_price",
  "invalid_quantity",
  "invalid_amount",
  "over_available",
  "too_small",
  "invalid_price",
  "short_of_funds",
  "changed_since_review",
] as const;
export type OrderBlockReason = (typeof ORDER_BLOCK_REASONS)[number];

export const STOP_ANSWERS = [
  "just_looking",
  "no_usdc_now",
  "not_sure_what_to_do",
  "something_broke",
  "fees_or_minimum",
  "dismissed",
] as const;
export type StopAnswer = (typeof STOP_ANSWERS)[number];

export const ERROR_SOURCES = [
  "resize_loop",
  "extension",
  "opaque",
  "cross_origin",
  "own_code",
] as const;
export type ErrorSource = (typeof ERROR_SOURCES)[number];

const EXTENSION_PROTOCOLS = [
  "chrome-extension:",
  "moz-extension:",
  "safari-extension:",
  "safari-web-extension:",
];

/** Where an uncaught error came from, from the error event's message and file and the page's own origin; nothing else about it is kept. */
export function classifyUncaughtError(
  message: string,
  filename: string,
  pageOrigin: string,
): ErrorSource {
  if (message.startsWith("ResizeObserver loop")) return "resize_loop";
  let url: URL | null = null;
  try {
    url = filename === "" ? null : new URL(filename);
  } catch {
    url = null;
  }
  if (url && EXTENSION_PROTOCOLS.includes(url.protocol)) return "extension";
  if (message === "Script error." || url === null) return "opaque";
  return url.origin === pageOrigin ? "own_code" : "cross_origin";
}

export const DEPOSIT_SOURCES = ["ticket", "account"] as const;
export type DepositSource = (typeof DEPOSIT_SOURCES)[number];

export const APP_ERROR_KINDS = ["route_boundary", "uncaught", "rejection"] as const;
export type AppErrorKind = (typeof APP_ERROR_KINDS)[number];

const OPEN_RESULTS = ["opened", "alreadyOpen", "refused", "notSent", "notAvailable"] as const;
const DEPOSIT_RESULTS = [
  "done",
  "refused",
  "busy",
  "waiting",
  "not-landed",
  "unknown",
  "stranded",
  "storage_refused",
  "error",
] as const;
const ORDER_RESULTS = [
  "open",
  "filled",
  "partiallyFilled",
  "cancelled",
  "rejected",
  "error",
] as const;
const ORDER_TYPES = ["market", "limit"] as const;
const FUN_MODE_STATES = ["on", "off"] as const;
const STEP_HOW = ["now", "already"] as const;

/**
 * Every event the terminal may send, with the only keys it may carry and the
 * closed list of values each key accepts. Nothing here can hold an address,
 * amount, size, price, URL, invite code or error text: a value outside its
 * list is sent as "other", and a key not listed is dropped.
 */
export const EVENT_SCHEMA = {
  wallet_connected: { wallet: WALLET_KINDS },
  wallet_tx_changed: {
    rule: WALLET_TX_RULES,
    chain: WALLET_TX_CHAINS,
    added: WALLET_TX_ADDED,
    lighthouse: WALLET_TX_LIGHTHOUSE,
    limit: WALLET_TX_LIMITS,
  },
  wallet_verified: {},
  account_opened: {},
  keys_ready: {},
  account_funded: {},
  invite_asked: {},
  account_open_result: { result: OPEN_RESULTS },
  deposit_opened: { from: DEPOSIT_SOURCES },
  deposit_submitted: {},
  deposit_result: {
    result: DEPOSIT_RESULTS,
    reason: FAILURE_REASONS,
    refusal: DEPOSIT_REFUSALS,
  },
  deposit_below_minimum: {},
  deposit_stop_reason: { answer: STOP_ANSWERS },
  order_submitted: { type: ORDER_TYPES },
  order_result: { result: ORDER_RESULTS, reason: FAILURE_REASONS },
  ticket_seen: {},
  order_blocked: { reason: ORDER_BLOCK_REASONS },
  quests_enabled: {},
  fun_mode_seen: { state: FUN_MODE_STATES },
  fun_mode_switched: { state: FUN_MODE_STATES },
  setup_step_seen: { step: SETUP_STEPS },
  setup_step_done: { step: SETUP_STEPS, how: STEP_HOW },
  setup_action: { step: SETUP_STEPS },
  setup_failed: { step: SETUP_STEPS, reason: FAILURE_REASONS, took: TOOK_BUCKETS },
  app_error: { kind: APP_ERROR_KINDS, source: ERROR_SOURCES },
} as const satisfies Record<string, Record<string, readonly string[]>>;

export type AnalyticsEvent = keyof typeof EVENT_SCHEMA;

type EventData<E extends AnalyticsEvent> = {
  [K in keyof (typeof EVENT_SCHEMA)[E]]?: (typeof EVENT_SCHEMA)[E][K] extends readonly (infer V)[]
    ? V
    : never;
};

const OTHER = "other";
const VERSION_LENGTH = 7;

/** The build that sent an event: the first characters of the deployed commit, or "dev". */
export function buildVersion(
  sha: string | undefined = process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA,
): string {
  const trimmed = sha?.trim() ?? "";
  return /^[0-9a-f]{7,}$/i.test(trimmed) ? trimmed.slice(0, VERSION_LENGTH).toLowerCase() : "dev";
}

/**
 * The data an event may send: only the schema's keys, each value from its
 * closed list or "other", plus the build version. Anything else is dropped.
 */
export function sanitizeEventData(
  event: string,
  data: Record<string, unknown> | undefined,
  version: string = buildVersion(),
): Record<string, string> | null {
  if (!Object.hasOwn(EVENT_SCHEMA, event)) return null;
  const schema: Record<string, readonly string[]> = EVENT_SCHEMA[event as AnalyticsEvent];
  const clean: Record<string, string> = {};
  for (const [key, allowed] of Object.entries(schema)) {
    if (!data || !Object.hasOwn(data, key)) continue;
    const value = data[key];
    if (value === undefined) continue;
    clean[key] = typeof value === "string" && allowed.includes(value) ? value : OTHER;
  }
  clean.v = version;
  return clean;
}

/**
 * Counts a funnel step. A missing tracker or a tracker that throws is
 * ignored, so analytics can never get in the way of trading.
 */
export function track<E extends AnalyticsEvent>(event: E, data?: EventData<E>): void {
  const clean = sanitizeEventData(event, data as Record<string, unknown> | undefined);
  if (!clean) return;
  try {
    window.umami?.track(event, clean);
  } catch {
    // Analytics never breaks the page.
  }
}

const TRACKER_POLL_MS = 250;
const TRACKER_WAIT_LIMIT_MS = 30_000;

/**
 * Runs `send` once the tracker script has loaded, which happens after the
 * page is interactive, so an event sent on mount is not lost. Gives up after
 * 30 s; returns a cancel.
 */
export function whenTrackerReady(send: () => void): () => void {
  if (window.umami) {
    send();
    return () => {};
  }
  let waited = 0;
  const timer = setInterval(() => {
    waited += TRACKER_POLL_MS;
    if (window.umami) send();
    if (window.umami || waited >= TRACKER_WAIT_LIMIT_MS) clearInterval(timer);
  }, TRACKER_POLL_MS);
  return () => clearInterval(timer);
}

const sentThisPageLoad = new Set<string>();

/** Sends `event` once per page load for the same `key`; later calls with that key do nothing. */
export function trackOnce<E extends AnalyticsEvent>(
  key: string,
  event: E,
  data?: EventData<E>,
): void {
  if (sentThisPageLoad.has(key)) return;
  sentThisPageLoad.add(key);
  track(event, data);
}

/** Forgets what `trackOnce` has sent. Tests only. */
export function resetTrackOnce(): void {
  sentThisPageLoad.clear();
}

const MAX_APP_ERRORS_PER_LOAD = 3;
let appErrorsSent = 0;

/** Counts an app error by kind only (and, for an uncaught one, where it came from), at most three per page load, so a loop of errors cannot flood the counts. */
export function trackAppError(kind: AppErrorKind, source?: ErrorSource): void {
  if (appErrorsSent >= MAX_APP_ERRORS_PER_LOAD) return;
  appErrorsSent += 1;
  track("app_error", kind === "uncaught" && source ? { kind, source } : { kind });
}

/** Forgets the app errors counted so far. Tests only. */
export function resetAppErrors(): void {
  appErrorsSent = 0;
}
