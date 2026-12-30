import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  NEXT_PROGRAM_ERROR,
  describeNextLayoutError,
  profitWaitingText,
} from "@/lib/rollup/nextRefusals";
import {
  PROGRAM_ERROR,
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

const PACKAGE_TYPES = path.join(import.meta.dirname, "../../node_modules/@noirwire/orderbook/dist");

/** Every `.d.ts` file the package ships, by path, with its text. */
function packageTypes(dir = PACKAGE_TYPES): Map<string, string> {
  const files = new Map<string, string>();
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) for (const [at, text] of packageTypes(full)) files.set(at, text);
    else if (entry.name.endsWith(".d.ts")) files.set(full, readFileSync(full, "utf8"));
  }
  return files;
}

/**
 * The refusals the package's next-layout calls name in their own documentation:
 * every name in backticks that reads like an error rather than one of the
 * package's own types, classes or constants.
 */
function nextLayoutRefusalNames(): string[] {
  const files = packageTypes();
  const declared = new Set<string>();
  for (const text of files.values()) {
    for (const match of text.matchAll(
      /\b(?:type|interface|class|enum|const|function)\s+([A-Z][A-Za-z0-9]*)/g,
    )) {
      declared.add(match[1]);
    }
  }
  const named = new Set<string>();
  for (const [file, text] of files) {
    if (!file.includes(`${path.sep}v4${path.sep}`)) continue;
    for (const match of text.matchAll(/`([A-Z][a-z][A-Za-z0-9]*)`/g)) {
      if (!declared.has(match[1])) named.add(match[1]);
    }
  }
  return [...named].sort();
}

/** The number the terminal knows a refusal by, from its name in either table; null for a name neither table has. */
function numberByName(name: string): number | null {
  const tables: Readonly<Record<string, number>>[] = [NEXT_PROGRAM_ERROR, PROGRAM_ERROR];
  for (const table of tables) {
    for (const [known, number] of Object.entries(table)) {
      if (known.toLowerCase() === name.toLowerCase()) return number;
    }
  }
  return null;
}

/** Refusals the package names that only the exchange's operators, keepers or own bots meet, never a trader's own call. */
const OPERATORS_ONLY = new Set([
  "DebtMarkUnnamed",
  "FireNotAlone",
  "GroupWaitUnsettled",
  "HeapAuditRange",
  "HeapCorrupt",
  "LossSettingsInvalid",
  "SessionTransitionInvalid",
  "VaultModeRefused",
  "VaultOutOfBounds",
  "WindDownEarly",
  "WindDownPrice",
  "WindDownState",
  "WrongPriceAccount",
]);

describe("the package's next-layout refusals", () => {
  const names = nextLayoutRefusalNames();

  it("finds the refusals the package documents", () => {
    expect(names).toContain("ExitNotFound");
    expect(names).toContain("WindDownState");
  });

  it.each(names.filter((name) => !OPERATORS_ONLY.has(name)))(
    "has plain words for %s, which a trader's own call can meet",
    (name) => {
      const number = numberByName(name);
      expect(number, `${name} has no number in the terminal's refusal tables`).not.toBeNull();
      const sentence = describeProgramError(number ?? -1);
      expect(sentence, name).not.toBeNull();
      for (const pattern of FORBIDDEN_IN_COPY) expect(sentence).not.toMatch(pattern);
      for (const dash of DASHES) expect(sentence).not.toContain(dash);
    },
  );

  it("lists as operators' only refusals the package still names", () => {
    for (const name of OPERATORS_ONLY) expect(names, name).toContain(name);
  });
});

describe("profit that waits", () => {
  const NOW = Date.UTC(2026, 11, 25, 10, 0, 0);

  it("is said in plain words, with the time when it is known", () => {
    const at = NOW + 30 * 60 * 1000;
    const timed = profitWaitingText(at, NOW);
    expect(timed).toMatch(/what you paid in/);
    expect(timed).toMatch(/Nothing moved\.$/);
    expect(timed).toContain(
      new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }),
    );
    const untimed = profitWaitingText(null, NOW);
    expect(untimed).toMatch(/Try again later/);
    for (const text of [timed, untimed])
      for (const dash of DASHES) expect(text).not.toContain(dash);
  });

  it("names every reason it waits, where a withdrawal or a move to spot is refused", () => {
    expect(describeProgramError(NEXT_PROGRAM_ERROR.profitWaiting)).toBe(
      "Profit above what you paid in is held for a while after a sharp price jump or an unpaid loss, and stays held while a market is paused or has no fresh price. You can withdraw up to what you paid in now. Try again later. Nothing moved.",
    );
    expect(describeTransferRefusal(NEXT_PROGRAM_ERROR.profitWaiting, true)).toBe(
      "While profit is held after a sharp price jump or an unpaid loss, nothing moves from collateral to spot, whatever the amount. Try again later. Nothing moved.",
    );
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
