import { ownerDataKeys, type KeyValueStore } from "../wallet/index";
import { parseOrderKeyCheckpoint, type OrderKeyCheckpoint } from "./sdk";

const keyFor = ownerDataKeys.keyCheckpoint;

/**
 * Where the four live order keys sit in the derivation (indices, the next
 * index to derive, and which retired keys are still cooling before they may
 * be reused - no secret, see `OrderKeyCheckpoint`), saved after every
 * confirmed keyed call so a reload recovers them in a handful of
 * derivations instead of `OrderKeyManager.fromView`'s full search, and a key
 * retired just before the reload is not handed out again early. A checkpoint
 * saved without the cooling fields still loads.
 */
export function loadCheckpoint(
  storage: KeyValueStore,
  ownerAddress: string,
): OrderKeyCheckpoint | null {
  const raw = storage.getItem(keyFor(ownerAddress));
  if (!raw) return null;
  try {
    return parseOrderKeyCheckpoint(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function saveCheckpoint(
  storage: KeyValueStore,
  ownerAddress: string,
  checkpoint: OrderKeyCheckpoint,
): void {
  storage.setItem(keyFor(ownerAddress), JSON.stringify(checkpoint));
}
