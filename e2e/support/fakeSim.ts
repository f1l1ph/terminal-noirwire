/**
 * Steers e2e/fake-sim/server.mts from the test process, over its own
 * control channel (`/__control/*`), never through the page. Everything the
 * page itself fetches still goes the real way, straight to this server's
 * public and dev routes.
 */
export const FAKE_SIM_PORT = 4200;
export const FAKE_SIM_URL = `http://127.0.0.1:${FAKE_SIM_PORT}`;
export const FAKE_SIM_WS_URL = `ws://127.0.0.1:${FAKE_SIM_PORT}/v1/stream`;

async function control(name: string): Promise<void> {
  const response = await fetch(`${FAKE_SIM_URL}/__control/${name}`, { method: "POST" });
  if (!response.ok) throw new Error(`The fake sim refused "${name}" (${response.status}).`);
}

export const fakeSim = {
  /** Back to the markets the server started with (three, by default), fresh, no traders, nothing recorded. */
  reset: () => control("reset"),
  /** Lists eleven perpetuals with every listing field (group, name, decimals, minimum, session), one of them closed. */
  allMarkets: () => control("markets/all"),
  /** The house maker's curve for every market: served and pushed fresh ("on"), served marked stale ("stale"), or not published at all ("off", the default). */
  curves: (mode: "on" | "off" | "stale") => control(`curves/${mode}`),
  /** Brings every listed session's next change to ten minutes away: the open stock markets close then, and the closed one opens. Call after allMarkets(). */
  sessionsClosing: () => control("sessions/closing"),
  /** Closes every open websocket and refuses new ones, until reconnect(). */
  disconnect: () => control("disconnect"),
  reconnect: () => control("reconnect"),
};
