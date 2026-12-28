import { bytesToHex, ownerDataKeys, type KeyValueStore } from "../wallet/index";

export type TrackedTriggerKind = "takeProfit" | "stopLoss";

export interface TrackedOrderSecret {
  market: string;
  secretHex: string;
  placedAtMs: number;
  /** A trigger's secret: kept past the cap, because the trigger has no expiry and can fire much later. */
  pinned?: true;
  /** Which trigger the secret belongs to: the order it places when it fires carries it. Kept once the pin goes, so a fill it fired still reads as that trigger. */
  trigger?: TrackedTriggerKind;
  /** For an exit an order carried: the handle the exchange set it under, while it is pinned. */
  handle?: string;
  /** When the exchange was seen to hold that exit. */
  heldAtMs?: number;
}

/** Bounds the store so it cannot grow without end; evicts oldest first (see BUILD-NOTES.md). */
const MAX_TRACKED = 20;
/** Room that order secrets always keep, however many triggers are pinned. */
const MIN_UNPINNED = 5;

const keyFor = ownerDataKeys.orderSecrets;

/**
 * Every order secret this session has placed for `ownerAddress`, so a reload
 * still recognises that order's fills on the public tape (DESIGN.md section
 * 3 is about the trader's own view; this is the browser-side half, for the
 * receipt-based "yours" recognition in `ownFills.ts`). Capped at the most
 * recent `MAX_TRACKED` rather than tracking each order's exact open/closed
 * lifecycle, which this terminal's session-only fill history does not need.
 * A pinned secret (a trigger's) is never evicted by the cap.
 */
export function loadTrackedSecrets(
  storage: KeyValueStore,
  ownerAddress: string,
): TrackedOrderSecret[] {
  const raw = storage.getItem(keyFor(ownerAddress));
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as TrackedOrderSecret[];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry) =>
        typeof entry?.market === "string" &&
        typeof entry?.secretHex === "string" &&
        typeof entry?.placedAtMs === "number",
    );
  } catch {
    return [];
  }
}

/** The oldest unpinned entries go first; a pinned one stays whatever the count. */
export function evictOldest(entries: TrackedOrderSecret[]): TrackedOrderSecret[] {
  const pinned = entries.filter((entry) => entry.pinned).length;
  const keepUnpinned = Math.max(MAX_TRACKED - pinned, MIN_UNPINNED);
  let toDrop = entries.length - pinned - keepUnpinned;
  if (toDrop <= 0) return entries;
  return entries.filter((entry) => {
    if (entry.pinned || toDrop <= 0) return true;
    toDrop -= 1;
    return false;
  });
}

export function trackSecret(
  storage: KeyValueStore,
  ownerAddress: string,
  market: string,
  secret: Uint8Array,
  trigger?: TrackedTriggerKind,
): TrackedOrderSecret[] {
  const existing = loadTrackedSecrets(storage, ownerAddress);
  const entry: TrackedOrderSecret = {
    market,
    secretHex: bytesToHex(secret),
    placedAtMs: Date.now(),
    ...(trigger ? { pinned: true as const, trigger } : {}),
  };
  const next = evictOldest([...existing, entry]);
  storage.setItem(keyFor(ownerAddress), JSON.stringify(next));
  return next;
}

/**
 * The secrets of the exits an order carries, tracked before the order is sent
 * as its own secret is, each named for its kind. One is pinned only once the
 * exchange reports holding it (`pinExitSecrets`), so an exit that was never
 * set ages out like an order's secret.
 */
export function trackExitSecrets(
  storage: KeyValueStore,
  ownerAddress: string,
  market: string,
  exits: readonly { kind: TrackedTriggerKind; secret: Uint8Array }[],
): void {
  if (exits.length === 0) return;
  const placedAtMs = Date.now();
  const added = exits.map((exit): TrackedOrderSecret => ({
    market,
    secretHex: bytesToHex(exit.secret),
    placedAtMs,
    trigger: exit.kind,
  }));
  const existing = loadTrackedSecrets(storage, ownerAddress);
  storage.setItem(keyFor(ownerAddress), JSON.stringify(evictOldest([...existing, ...added])));
}

/** Pins the secrets of the exits the exchange reported setting, each under its handle, as held at `heldAtMs`. */
export function pinExitSecrets(
  storage: KeyValueStore,
  ownerAddress: string,
  held: readonly { secret: Uint8Array; handle: bigint }[],
  heldAtMs: number,
): void {
  if (held.length === 0) return;
  const handles = new Map(held.map((exit) => [bytesToHex(exit.secret), exit.handle.toString()]));
  let changed = false;
  const next = loadTrackedSecrets(storage, ownerAddress).map((entry): TrackedOrderSecret => {
    const handle = handles.get(entry.secretHex);
    if (handle === undefined) return entry;
    changed = true;
    return { ...entry, pinned: true, handle, heldAtMs };
  });
  if (changed) storage.setItem(keyFor(ownerAddress), JSON.stringify(next));
}

/** Forgets the secrets of an order that was never sent, so they do not take the place of one that was. */
export function untrackSecret(
  storage: KeyValueStore,
  ownerAddress: string,
  ...secrets: Uint8Array[]
): void {
  const forgotten = new Set(secrets.map(bytesToHex));
  const existing = loadTrackedSecrets(storage, ownerAddress);
  const next = existing.filter((entry) => !forgotten.has(entry.secretHex));
  if (next.length !== existing.length) storage.setItem(keyFor(ownerAddress), JSON.stringify(next));
}

/** A secret whose pin has gone: it ages out like an order's, still named for its trigger. */
function released(entry: TrackedOrderSecret): TrackedOrderSecret {
  return {
    market: entry.market,
    secretHex: entry.secretHex,
    placedAtMs: entry.placedAtMs,
    ...(entry.trigger ? { trigger: entry.trigger } : {}),
  };
}

/**
 * Releases the pins `gone` picks and moves those secrets to the newest end:
 * a trigger that has just gone may have just fired, and its fill stays known
 * for as long as a new order's would.
 */
function releasePins(
  storage: KeyValueStore,
  ownerAddress: string,
  gone: (entry: TrackedOrderSecret) => boolean,
): void {
  const kept: TrackedOrderSecret[] = [];
  const freed: TrackedOrderSecret[] = [];
  for (const entry of loadTrackedSecrets(storage, ownerAddress)) {
    if (entry.pinned && gone(entry)) freed.push(released(entry));
    else kept.push(entry);
  }
  if (freed.length === 0) return;
  storage.setItem(keyFor(ownerAddress), JSON.stringify(evictOldest([...kept, ...freed])));
}

/**
 * Releases the pin of a trigger's secrets: the trigger is gone, cancelled or
 * replaced, so its secret ages out like an order's. `except` is the secret of
 * the trigger that replaced it.
 */
export function unpinTriggerSecrets(
  storage: KeyValueStore,
  ownerAddress: string,
  market: string,
  trigger: TrackedTriggerKind,
  except?: Uint8Array,
): void {
  const keep = except ? bytesToHex(except) : null;
  releasePins(
    storage,
    ownerAddress,
    (entry) => entry.market === market && entry.trigger === trigger && entry.secretHex !== keep,
  );
}

/**
 * Releases the pins of the exits on `market` that a list of its exits, read
 * from `listedFromMs`, no longer holds by handle. Only an exit the exchange
 * was seen to hold before that read began counts as gone.
 */
export function releaseGoneExits(
  storage: KeyValueStore,
  ownerAddress: string,
  market: string,
  listed: readonly bigint[],
  listedFromMs: number,
): void {
  const held = new Set(listed.map(String));
  releasePins(
    storage,
    ownerAddress,
    (entry) =>
      entry.market === market &&
      entry.handle !== undefined &&
      entry.heldAtMs !== undefined &&
      entry.heldAtMs <= listedFromMs &&
      !held.has(entry.handle),
  );
}
