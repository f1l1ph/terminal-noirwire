import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildVersion,
  classifyUncaughtError,
  EVENT_SCHEMA,
  resetAppErrors,
  resetTrackOnce,
  sanitizeEventData,
  track,
  trackAppError,
  trackOnce,
  walletKindOf,
  whenTrackerReady,
} from "@/lib/analytics";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetTrackOnce();
  resetAppErrors();
});

describe("track", () => {
  it("does nothing when the tracker is not loaded", () => {
    vi.stubGlobal("window", {});
    expect(() => track("order_submitted", { type: "limit" })).not.toThrow();
  });

  it("never throws when the tracker does", () => {
    vi.stubGlobal("window", {
      umami: {
        track: () => {
          throw new Error("blocked");
        },
      },
    });
    expect(() => track("wallet_connected")).not.toThrow();
  });

  it("hands the tracker the event, its allowed data and the build version", () => {
    vi.stubEnv("NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA", "86A9F8C1234567890abcdef");
    const umamiTrack = vi.fn();
    vi.stubGlobal("window", { umami: { track: umamiTrack } });
    track("deposit_result", { result: "done" });
    expect(umamiTrack).toHaveBeenCalledWith("deposit_result", { result: "done", v: "86a9f8c" });
  });

  it("drops anything the schema does not allow before it reaches the tracker", () => {
    const umamiTrack = vi.fn();
    vi.stubGlobal("window", { umami: { track: umamiTrack } });
    const leaky = {
      result: "error",
      reason: "Failed to fetch https://rpc.example/?api-key=secret",
      address: "So11111111111111111111111111111111111111112",
      amount: "25.00",
    } as unknown as Parameters<typeof track<"deposit_result">>[1];
    track("deposit_result", leaky);
    const sent = umamiTrack.mock.calls[0][1];
    expect(sent).toEqual({ result: "error", reason: "other", v: "dev" });
    expect(JSON.stringify(sent)).not.toMatch(/secret|So111|25\.00|https/);
  });

  it("sends nothing for an event that is not in the schema", () => {
    const umamiTrack = vi.fn();
    vi.stubGlobal("window", { umami: { track: umamiTrack } });
    track("made_up" as never);
    expect(umamiTrack).not.toHaveBeenCalled();
  });
});

describe("sanitizeEventData", () => {
  it("keeps a listed value", () => {
    expect(
      sanitizeEventData("setup_step_done", { step: "keys", how: "already" }, "abc1234"),
    ).toEqual({ step: "keys", how: "already", v: "abc1234" });
  });

  it("turns an unlisted value into other", () => {
    expect(sanitizeEventData("setup_step_seen", { step: "withdraw" }, "dev")).toEqual({
      step: "other",
      v: "dev",
    });
  });

  it("turns a non-string value into other", () => {
    expect(sanitizeEventData("order_blocked", { reason: 42 }, "dev")).toEqual({
      reason: "other",
      v: "dev",
    });
    expect(sanitizeEventData("order_blocked", { reason: { text: "x" } }, "dev")).toEqual({
      reason: "other",
      v: "dev",
    });
  });

  it("counts where the deposit form was opened from, and nothing else about it", () => {
    expect(sanitizeEventData("deposit_opened", { from: "ticket" }, "dev")).toEqual({
      from: "ticket",
      v: "dev",
    });
    expect(
      sanitizeEventData("deposit_opened", { from: "https://x.test", amount: "25" }, "dev"),
    ).toEqual({ from: "other", v: "dev" });
    expect(Object.keys(EVENT_SCHEMA.deposit_opened)).toEqual(["from"]);
  });

  it("drops an unknown key and leaves an omitted one out", () => {
    expect(sanitizeEventData("setup_failed", { step: "open", invite: "ABC-123" }, "dev")).toEqual({
      step: "open",
      v: "dev",
    });
  });

  it("does not read keys from the prototype", () => {
    const data = Object.create({ step: "open" }) as Record<string, unknown>;
    expect(sanitizeEventData("setup_action", data, "dev")).toEqual({ v: "dev" });
  });

  it("cannot be told to overwrite the version", () => {
    expect(sanitizeEventData("wallet_connected", { v: "spoofed" }, "dev")).toEqual({ v: "dev" });
  });

  it("returns null for an event outside the schema, including inherited names", () => {
    expect(sanitizeEventData("made_up", {}, "dev")).toBeNull();
    expect(sanitizeEventData("toString", {}, "dev")).toBeNull();
  });

  it("only ever lists short snake-case or known words, never free text", () => {
    for (const keys of Object.values(EVENT_SCHEMA)) {
      for (const values of Object.values(keys as Record<string, readonly string[]>)) {
        for (const value of values) expect(value).toMatch(/^[A-Za-z0-9_-]{1,32}$/);
      }
    }
  });
});

describe("buildVersion", () => {
  it("is the first seven characters of a commit sha, lower-cased", () => {
    expect(buildVersion("86A9F8CDEADBEEF")).toBe("86a9f8c");
  });

  it("is dev when there is no sha or it is not a sha", () => {
    expect(buildVersion(undefined)).toBe("dev");
    expect(buildVersion("")).toBe("dev");
    expect(buildVersion("main")).toBe("dev");
    expect(buildVersion("abc12")).toBe("dev");
  });
});

describe("trackOnce", () => {
  it("sends once per key per page load", () => {
    const umamiTrack = vi.fn();
    vi.stubGlobal("window", { umami: { track: umamiTrack } });
    trackOnce("ticket", "ticket_seen");
    trackOnce("ticket", "ticket_seen");
    trackOnce("other", "ticket_seen");
    expect(umamiTrack).toHaveBeenCalledTimes(2);
  });
});

describe("whenTrackerReady", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends at once when the tracker is already loaded", () => {
    vi.stubGlobal("window", { umami: { track: vi.fn() } });
    const send = vi.fn();
    whenTrackerReady(send);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("sends once the tracker arrives, and only once", () => {
    vi.useFakeTimers();
    const page: { umami?: { track: () => void } } = {};
    vi.stubGlobal("window", page);
    const send = vi.fn();
    whenTrackerReady(send);
    vi.advanceTimersByTime(1_000);
    expect(send).not.toHaveBeenCalled();
    page.umami = { track: vi.fn() };
    vi.advanceTimersByTime(5_000);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("gives up after 30 seconds without a tracker", () => {
    vi.useFakeTimers();
    const page: { umami?: { track: () => void } } = {};
    vi.stubGlobal("window", page);
    const send = vi.fn();
    whenTrackerReady(send);
    vi.advanceTimersByTime(30_000);
    page.umami = { track: vi.fn() };
    vi.advanceTimersByTime(5_000);
    expect(send).not.toHaveBeenCalled();
  });

  it("sends nothing after it is cancelled", () => {
    vi.useFakeTimers();
    const page: { umami?: { track: () => void } } = {};
    vi.stubGlobal("window", page);
    const send = vi.fn();
    const cancel = whenTrackerReady(send);
    cancel();
    page.umami = { track: vi.fn() };
    vi.advanceTimersByTime(5_000);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("classifyUncaughtError", () => {
  const PAGE = "https://terminal.example";

  it("calls a ResizeObserver notice a resize loop whatever file it names", () => {
    expect(
      classifyUncaughtError(
        "ResizeObserver loop completed with undelivered notifications.",
        `${PAGE}/_next/a.js`,
        PAGE,
      ),
    ).toBe("resize_loop");
  });

  it("recognises each extension protocol", () => {
    for (const protocol of [
      "chrome-extension",
      "moz-extension",
      "safari-extension",
      "safari-web-extension",
    ]) {
      expect(classifyUncaughtError("boom", `${protocol}://abc/inject.js`, PAGE)).toBe("extension");
    }
  });

  it("calls a hidden error opaque: the browser's placeholder message or no file", () => {
    expect(classifyUncaughtError("Script error.", "", PAGE)).toBe("opaque");
    expect(classifyUncaughtError("Script error.", "https://cdn.test/x.js", PAGE)).toBe("opaque");
    expect(classifyUncaughtError("boom", "", PAGE)).toBe("opaque");
    expect(classifyUncaughtError("boom", "not a url", PAGE)).toBe("opaque");
  });

  it("tells this page's own files from another origin's", () => {
    expect(classifyUncaughtError("boom", `${PAGE}/_next/a.js`, PAGE)).toBe("own_code");
    expect(classifyUncaughtError("boom", "https://cdn.test/x.js", PAGE)).toBe("cross_origin");
    expect(classifyUncaughtError("boom", "http://terminal.example/a.js", PAGE)).toBe(
      "cross_origin",
    );
  });
});

describe("the source of an uncaught error", () => {
  it("is sent with an uncaught error, and never with another kind", () => {
    const umamiTrack = vi.fn();
    vi.stubGlobal("window", { umami: { track: umamiTrack } });
    trackAppError("uncaught", "extension");
    trackAppError("rejection", "own_code");
    expect(umamiTrack.mock.calls).toEqual([
      ["app_error", { kind: "uncaught", source: "extension", v: "dev" }],
      ["app_error", { kind: "rejection", v: "dev" }],
    ]);
  });

  it("is turned into other when it is not on the list", () => {
    expect(
      sanitizeEventData("app_error", { kind: "uncaught", source: "https://x.test/a.js" }, "dev"),
    ).toEqual({ kind: "uncaught", source: "other", v: "dev" });
  });
});

describe("trackAppError", () => {
  it("sends the kind only, at most three times per page load", () => {
    const umamiTrack = vi.fn();
    vi.stubGlobal("window", { umami: { track: umamiTrack } });
    for (const kind of [
      "uncaught",
      "rejection",
      "route_boundary",
      "uncaught",
      "rejection",
    ] as const) {
      trackAppError(kind);
    }
    expect(umamiTrack.mock.calls).toEqual([
      ["app_error", { kind: "uncaught", v: "dev" }],
      ["app_error", { kind: "rejection", v: "dev" }],
      ["app_error", { kind: "route_boundary", v: "dev" }],
    ]);
  });
});

describe("wallet_tx_changed", () => {
  it("keeps each key's listed values and turns anything else into other", () => {
    expect(
      sanitizeEventData("wallet_tx_changed", {
        rule: "limit_over_cap",
        chain: "mainnet",
        added: "4_plus",
        lighthouse: "yes",
        limit: "50k_to_100k",
      }),
    ).toEqual({
      rule: "limit_over_cap",
      chain: "mainnet",
      added: "4_plus",
      lighthouse: "yes",
      limit: "50k_to_100k",
      v: "dev",
    });
    expect(
      sanitizeEventData("wallet_tx_changed", {
        rule: "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95",
        chain: "devnet",
        added: 2,
        lighthouse: "maybe",
        limit: "71119",
        program: "x",
      }),
    ).toEqual({
      rule: "other",
      chain: "other",
      added: "other",
      lighthouse: "other",
      limit: "other",
      v: "dev",
    });
  });
});

describe("walletKindOf", () => {
  it("maps the known wallets by name, whatever the case", () => {
    expect(
      [
        "Phantom",
        "Solflare",
        "Backpack",
        "Jupiter Wallet",
        "OKX Wallet",
        "Coinbase Wallet",
        "Trust Wallet",
        "Magic Eden",
        "Glow",
        " phantom ",
      ].map(walletKindOf),
    ).toEqual([
      "phantom",
      "solflare",
      "backpack",
      "jupiter",
      "okx",
      "coinbase",
      "trust",
      "magic_eden",
      "glow",
      "phantom",
    ]);
  });

  it("calls any other wallet, and no wallet, other", () => {
    expect(walletKindOf("Some New Wallet")).toBe("other");
    expect(walletKindOf("Phantomish")).toBe("other");
    expect(walletKindOf("")).toBe("other");
    expect(walletKindOf(null)).toBe("other");
  });

  it("is what wallet_connected carries", () => {
    expect(sanitizeEventData("wallet_connected", { wallet: walletKindOf("Backpack") })).toEqual({
      wallet: "backpack",
      v: "dev",
    });
  });
});
