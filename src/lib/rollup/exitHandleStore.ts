import { ownerDataKeys, type KeyValueStore } from "../wallet/index";

export type ExitHandleKind = "takeProfit" | "stopLoss";

/** One exit this device set: the market, its kind, and the handle the exchange cancels it by. */
export interface KeptExitHandle {
  marketId: number;
  kind: ExitHandleKind;
  handle: bigint;
}

interface StoredHandle {
  marketId: number;
  kind: ExitHandleKind;
  handle: string;
}

/** Bounds the record; the oldest are dropped first. */
const MAX_KEPT = 64;

const keyFor = ownerDataKeys.exitHandles;

const isStored = (entry: unknown): entry is StoredHandle => {
  const candidate = entry as Partial<StoredHandle> | null;
  return (
    typeof candidate?.marketId === "number" &&
    (candidate.kind === "takeProfit" || candidate.kind === "stopLoss") &&
    typeof candidate.handle === "string" &&
    /^\d+$/.test(candidate.handle)
  );
};

/**
 * The exits this device set for `ownerAddress`, oldest first. An exit can
 * only be cancelled by its handle, and the handle is only ever shown in the
 * result of the call that set it, so it is kept here to outlive a reload.
 */
export function loadExitHandles(storage: KeyValueStore, ownerAddress: string): KeptExitHandle[] {
  const raw = storage.getItem(keyFor(ownerAddress));
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isStored).map((entry) => ({ ...entry, handle: BigInt(entry.handle) }));
  } catch {
    return [];
  }
}

function save(storage: KeyValueStore, ownerAddress: string, kept: KeptExitHandle[]): void {
  const stored: StoredHandle[] = kept
    .slice(-MAX_KEPT)
    .map((entry) => ({ ...entry, handle: entry.handle.toString() }));
  storage.setItem(keyFor(ownerAddress), JSON.stringify(stored));
}

const same = (entry: KeptExitHandle, marketId: number, kind: ExitHandleKind, handle: bigint) =>
  entry.marketId === marketId && entry.kind === kind && entry.handle === handle;

export function rememberExitHandle(
  storage: KeyValueStore,
  ownerAddress: string,
  marketId: number,
  kind: ExitHandleKind,
  handle: bigint,
): void {
  const kept = loadExitHandles(storage, ownerAddress);
  if (kept.some((entry) => same(entry, marketId, kind, handle))) return;
  save(storage, ownerAddress, [...kept, { marketId, kind, handle }]);
}

export function forgetExitHandle(
  storage: KeyValueStore,
  ownerAddress: string,
  marketId: number,
  kind: ExitHandleKind,
  handle: bigint,
): void {
  const kept = loadExitHandles(storage, ownerAddress);
  save(
    storage,
    ownerAddress,
    kept.filter((entry) => !same(entry, marketId, kind, handle)),
  );
}
