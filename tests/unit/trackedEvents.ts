import { vi } from "vitest";

/** Replaces the page's tracker with a spy; undo with `vi.unstubAllGlobals()`. */
export function captureTracking() {
  const umamiTrack = vi.fn();
  vi.stubGlobal("window", { umami: { track: umamiTrack } });
  return umamiTrack;
}

/** The rules of the `wallet_tx_changed` events the spy saw, in order. */
export const refusalRules = (umamiTrack: ReturnType<typeof vi.fn>) =>
  umamiTrack.mock.calls
    .filter(([event]) => event === "wallet_tx_changed")
    .map(([, data]) => (data as { rule: string }).rule);
