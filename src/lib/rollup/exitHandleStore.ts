import { ownerDataKeys, type KeyValueStore } from "../wallet/index";
import type { ExitKindName as ExitHandleKind, ExitSource, NextLayoutCalls } from "./sdkNext";

/** One exit this device set: the market, its kind, the handle the exchange cancels it by, and whether it was set on the position or carried by an order. */
export interface KeptExitHandle {
  marketId: number;
  kind: ExitHandleKind;
  handle: bigint;
  source: ExitSource;
}

/** A handle as kept, with the exchange program it was set on; a record kept before that was named reads as the program asking. */
interface StoredHandle {
  program?: string;
  marketId: number;
  kind: ExitHandleKind;
  handle: string;
  source?: ExitSource;
}

const keyFor = ownerDataKeys.exitHandles;

const isStored = (entry: unknown): entry is StoredHandle => {
  const candidate = entry as Partial<StoredHandle> | null;
  return (
    typeof candidate?.marketId === "number" &&
    (candidate.kind === "takeProfit" || candidate.kind === "stopLoss") &&
    typeof candidate.handle === "string" &&
    /^\d+$/.test(candidate.handle) &&
    (candidate.program === undefined || typeof candidate.program === "string")
  );
};

function readStored(storage: KeyValueStore, ownerAddress: string): StoredHandle[] {
  const raw = storage.getItem(keyFor(ownerAddress));
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isStored) : [];
  } catch {
    return [];
  }
}

const ofProgram = (entry: StoredHandle, program: string) =>
  entry.program === undefined || entry.program === program;

/**
 * The exits this device set for `ownerAddress` on exchange program `program`,
 * oldest first. An exit can only be cancelled by its handle, and the handle is
 * only ever shown in the result of the call that set it, so it is kept here to
 * outlive a reload. None is ever dropped for age or number: a handle goes only
 * when its exit is known to be gone.
 */
export function loadExitHandles(
  storage: KeyValueStore,
  ownerAddress: string,
  program: string,
): KeptExitHandle[] {
  return readStored(storage, ownerAddress)
    .filter((entry) => ofProgram(entry, program))
    .map((entry) => ({
      marketId: entry.marketId,
      kind: entry.kind,
      handle: BigInt(entry.handle),
      source: entry.source === "order" ? "order" : "position",
    }));
}

function save(
  storage: KeyValueStore,
  ownerAddress: string,
  program: string,
  kept: KeptExitHandle[],
): void {
  const others = readStored(storage, ownerAddress).filter((entry) => !ofProgram(entry, program));
  const stored: StoredHandle[] = kept.map((entry) => ({
    program,
    ...entry,
    handle: entry.handle.toString(),
  }));
  storage.setItem(keyFor(ownerAddress), JSON.stringify([...others, ...stored]));
}

const same = (entry: KeptExitHandle, marketId: number, kind: ExitHandleKind, handle: bigint) =>
  entry.marketId === marketId && entry.kind === kind && entry.handle === handle;

export function rememberExitHandle(
  storage: KeyValueStore,
  ownerAddress: string,
  program: string,
  marketId: number,
  kind: ExitHandleKind,
  handle: bigint,
  source: ExitSource = "position",
): void {
  const kept = loadExitHandles(storage, ownerAddress, program);
  if (kept.some((entry) => same(entry, marketId, kind, handle))) return;
  save(storage, ownerAddress, program, [...kept, { marketId, kind, handle, source }]);
}

export function forgetExitHandle(
  storage: KeyValueStore,
  ownerAddress: string,
  program: string,
  marketId: number,
  kind: ExitHandleKind,
  handle: bigint,
): void {
  const kept = loadExitHandles(storage, ownerAddress, program);
  save(
    storage,
    ownerAddress,
    program,
    kept.filter((entry) => !same(entry, marketId, kind, handle)),
  );
}

type ExitBuilder = Pick<
  NextLayoutCalls,
  "programId" | "rememberExit" | "forgetExit" | "exitHandles"
>;

const programOf = (calls: ExitBuilder) => calls.programId.toBase58();

/** Hands a session's builder every exit this device kept for `ownerAddress` on its program. */
export function restoreExitHandles(
  storage: KeyValueStore,
  ownerAddress: string,
  calls: ExitBuilder,
): void {
  for (const kept of loadExitHandles(storage, ownerAddress, programOf(calls))) {
    calls.rememberExit(kept.marketId, kept.kind, kept.handle, kept.source);
  }
}

/** Keeps an exit's handle in the session's builder and in storage both. */
export function keepExit(
  storage: KeyValueStore,
  ownerAddress: string,
  calls: ExitBuilder,
  { marketId, kind, handle, source }: KeptExitHandle,
): void {
  calls.rememberExit(marketId, kind, handle, source);
  rememberExitHandle(storage, ownerAddress, programOf(calls), marketId, kind, handle, source);
}

/** Lets go of an exit's handle in the session's builder and in storage both. */
export function dropExit(
  storage: KeyValueStore,
  ownerAddress: string,
  calls: ExitBuilder,
  marketId: number,
  kind: ExitHandleKind,
  handle: bigint,
): void {
  calls.forgetExit(marketId, kind, handle);
  forgetExitHandle(storage, ownerAddress, programOf(calls), marketId, kind, handle);
}

/** The handles of `kind` on `marketId` kept in the session's builder and in storage, each once. */
export function keptHandlesOn(
  storage: KeyValueStore,
  ownerAddress: string,
  calls: ExitBuilder,
  marketId: number,
  kind: ExitHandleKind,
): bigint[] {
  const stored = loadExitHandles(storage, ownerAddress, programOf(calls))
    .filter((kept) => kept.marketId === marketId && kept.kind === kind)
    .map((kept) => kept.handle);
  return [...new Set([...calls.exitHandles(marketId, kind), ...stored])];
}
