import { MarketDataRequestError } from "./client";
import { curvePollDelayMs } from "./curve";
import type { CurveResponse } from "@/lib/sim-api/schema";

/** Whether an error says the service has no curve route at all. */
export function isCurveNotOffered(error: unknown): boolean {
  return error instanceof MarketDataRequestError && error.status === 404;
}

/**
 * Asks for a curve again and again, with growing waits while the service gives
 * none or does not answer. A service without the route (404) is not asked
 * again. Returns the function that stops it.
 */
export function pollCurve(options: {
  ask: () => Promise<CurveResponse | null>;
  onAnswer: (answer: CurveResponse | null) => void;
  onNotOffered: () => void;
}): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  const later = () => {
    timer = setTimeout(poll, curvePollDelayMs(failures));
  };
  const poll = () => {
    options.ask().then(
      (answer) => {
        if (stopped) return;
        failures = answer === null ? failures + 1 : 0;
        options.onAnswer(answer);
        later();
      },
      (error) => {
        if (stopped) return;
        if (isCurveNotOffered(error)) {
          options.onNotOffered();
          return;
        }
        failures += 1;
        later();
      },
    );
  };
  poll();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
