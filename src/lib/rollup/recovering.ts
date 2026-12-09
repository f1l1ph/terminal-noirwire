/** `OrderKeysRecovering`'s name: a device that rebuilt its order keys from the view waits one cooldown before its first signed instruction. */
export const KEYS_RECOVERING_NAME = "OrderKeysRecovering";

/** The longest remaining wait the client sits out by itself before retrying; a longer one is shown to the trader instead. */
export const RECOVERING_AUTO_WAIT_MS = 10_000;

export function isKeysRecovering(error: unknown): error is Error & { readyAtMs: number } {
  return (
    error instanceof Error &&
    error.name === KEYS_RECOVERING_NAME &&
    typeof (error as { readyAtMs?: unknown }).readyAtMs === "number"
  );
}

/** The plain sentence for keys that are still getting ready, with the seconds left. Nothing was sent. */
export function keysRecoveringText(readyAtMs: number, nowMs: number): string {
  const seconds = Math.max(1, Math.ceil((readyAtMs - nowMs) / 1000));
  return `Your order keys are getting ready on this device. Trading opens in about ${seconds} ${seconds === 1 ? "second" : "seconds"}. Nothing was sent.`;
}
