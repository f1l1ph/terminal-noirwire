import { describe, expect, it } from "vitest";
import {
  NEXT_PROGRAM_ERROR,
  describeNextLayoutError,
  profitWaitingText,
  profitFreesAtMs,
} from "@/lib/rollup/nextRefusals";
import {
  describeProgramError,
  describeTransactionError,
  describeTransferRefusal,
} from "@/lib/rollup/refusals";

/** The next layout's errors a trader's own call can meet, by number, as the program names them. */
const TRADER_ERRORS: Readonly<Record<number, string>> = {
  188: "HeapFull",
  192: "RiskPageMismatch",
  193: "RiskRowMissing",
  194: "FeatureGateClosed",
  197: "SignedOpenStillValid",
  198: "ChainIncomplete",
  199: "PoolPageMismatch",
  201: "CancelLimitInvalid",
  203: "ExitInvalid",
  204: "ExitLimit",
  205: "ExitNotFound",
  207: "HeapShort",
  208: "HeapBestEffortFull",
  209: "ExitOnClosingOrder",
  220: "SessionClosed",
  225: "MarketExtMissing",
  235: "MarginModeLocked",
  236: "IsolatedNeedsInlineSlot",
  237: "IsolatedBucketShort",
  238: "IsolatedDebtOutstanding",
  239: "NotIsolated",
  240: "IsolatedInflowClosed",
  268: "InboxClosed",
  269: "DepositTooSmall",
  270: "InboxFull",
  302: "CustodyShort",
  306: "PauseNotSettled",
  311: "ProfitWaiting",
  313: "PrincipalUnnamed",
  331: "DepositClaimEmpty",
};

const FORBIDDEN_IN_COPY = [/\bprogram error\b/i, /\b6\d{3}\b/, /\bcode \d/i, /0x[0-9a-f]+/i];
const DASHES = [String.fromCharCode(0x2014), String.fromCharCode(0x2013)];

describe("the next layout's refusals", () => {
  it.each(Object.entries(TRADER_ERRORS))("has a plain sentence for %s (%s)", (number, name) => {
    const sentence = describeNextLayoutError(Number(number));
    expect(sentence, name).not.toBeNull();
    for (const pattern of FORBIDDEN_IN_COPY) expect(sentence).not.toMatch(pattern);
    for (const dash of DASHES) expect(sentence).not.toContain(dash);
    expect(sentence?.trim().endsWith("."), name).toBe(true);
  });

  it("names each error by the number the program gives it", () => {
    for (const [name, number] of Object.entries(NEXT_PROGRAM_ERROR)) {
      expect(TRADER_ERRORS[number], name).toBeDefined();
      expect(TRADER_ERRORS[number].toLowerCase()).toBe(name.toLowerCase());
    }
  });

  it("is what the shared refusal copy falls back to", () => {
    expect(describeProgramError(220)).toBe(describeNextLayoutError(220));
    expect(describeTransactionError(6000 + 311, {})).toBe(describeNextLayoutError(311));
  });

  it("leaves numbers outside the next layout's trader errors to the caller", () => {
    expect(describeNextLayoutError(280)).toBeNull();
    expect(describeNextLayoutError(5000)).toBeNull();
  });

  it("tells a trader closing a position on a closed market that only a reducing order runs", () => {
    expect(describeNextLayoutError(220)).toMatch(/reduces your position/);
  });

  it("calls a missing isolated slot a position slot, as the order ticket does", () => {
    expect(describeNextLayoutError(236)).toBe(
      "Isolated margin needs a free position slot, and all four of your account's slots are in use. Close a position first. Nothing was changed.",
    );
  });
});

describe("profit that waits", () => {
  const NOW = Date.UTC(2026, 11, 25, 10, 0, 0);

  it("frees up the profit wait after the last market settled", () => {
    expect(profitFreesAtMs([100n, 300n, 200n], 600)).toBe((300 + 600) * 1000);
  });

  it("knows no time when no market has a settle time yet", () => {
    expect(profitFreesAtMs([0n, 0n], 600)).toBeNull();
    expect(profitFreesAtMs([], 600)).toBeNull();
  });

  it("is said in plain words, with the time when it is known", () => {
    const at = NOW + 30 * 60 * 1000;
    const timed = profitWaitingText(at, NOW);
    expect(timed).toMatch(/what you paid in/);
    expect(timed).toMatch(/Nothing moved\.$/);
    expect(timed).toContain(
      new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }),
    );
    const untimed = profitWaitingText(null, NOW);
    expect(untimed).toMatch(/once every market has settled/);
    for (const text of [timed, untimed])
      for (const dash of DASHES) expect(text).not.toContain(dash);
  });

  it("does not name a time already past", () => {
    expect(profitWaitingText(NOW - 1, NOW)).toBe(profitWaitingText(null, NOW));
  });
});

describe("a refused move between collateral and spot", () => {
  it("says no move to spot goes through while profit waits, whatever the amount", () => {
    const text = describeTransferRefusal(NEXT_PROGRAM_ERROR.profitWaiting, true);
    expect(text).toMatch(/nothing moves from collateral to spot/i);
    expect(text).not.toMatch(/withdrawn/);
  });

  it("words every other refusal as the program's own sentence", () => {
    expect(describeTransferRefusal(NEXT_PROGRAM_ERROR.exitInvalid, true)).toBe(
      describeProgramError(NEXT_PROGRAM_ERROR.exitInvalid),
    );
    expect(describeTransferRefusal(NEXT_PROGRAM_ERROR.profitWaiting, false)).toBe(
      describeProgramError(NEXT_PROGRAM_ERROR.profitWaiting),
    );
  });
});
