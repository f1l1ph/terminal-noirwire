import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/reference-history/route";
import {
  fetchReferenceHistory,
  referenceHistoryUrl,
  referenceLabel,
  referenceProductOf,
} from "@/lib/market-data/reference-history";

const NOW_MS = 1_700_000_400_000;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("which reference backs a market's chart", () => {
  it("is the Coinbase product of the same asset for SOL, BTC and ETH", () => {
    expect(referenceProductOf("NSOL-PERP")).toBe("SOL-USD");
    expect(referenceProductOf("NSOL-NUSD")).toBe("SOL-USD");
    expect(referenceProductOf("NBTC-PERP")).toBe("BTC-USD");
    expect(referenceProductOf("NETH-PERP")).toBe("ETH-USD");
  });

  it("is none for any other market, so no other asset's history is drawn behind it", () => {
    for (const id of ["NHYPE-PERP", "NNVDA-PERP", "NGME-PERP", "NXAU-PERP", "NSPYX-PERP", ""]) {
      expect(referenceProductOf(id)).toBeNull();
    }
    expect(referenceProductOf(undefined)).toBeNull();
  });

  it("is none for a market id that names a property every object inherits", () => {
    for (const id of ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"]) {
      expect(referenceProductOf(id)).toBeNull();
    }
  });

  it("names the pair it is drawn from", () => {
    expect(referenceLabel("BTC-USD")).toContain("BTC/USD");
  });

  it("asks the source for that product's candles", () => {
    const url = new URL(referenceHistoryUrl("1D", NOW_MS, "ETH-USD"));
    expect(url.pathname).toBe("/products/ETH-USD/candles");
  });
});

describe("the page asking for a market's reference", () => {
  it("names the market to the same-origin route", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response("{}", { status: 502 }));
    await expect(
      fetchReferenceHistory("1H", undefined, fetchImpl, NOW_MS, "NBTC-PERP"),
    ).rejects.toThrow();
    expect(fetchImpl.mock.calls[0]?.[0]).toBe("/api/reference-history?range=1H&market=NBTC-PERP");
  });
});

describe("GET /api/reference-history with a market", () => {
  function request(query: string): Request {
    return new Request(`https://terminal.example/api/reference-history${query}`);
  }

  it("fetches the market's own product", async () => {
    vi.useFakeTimers({ now: NOW_MS, toFake: ["Date"] });
    const upstream = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify([]), { status: 200 }),
    );
    vi.stubGlobal("fetch", upstream);
    await GET(request("?range=1D&market=NBTC-PERP"));
    expect(String(upstream.mock.calls[0]?.[0])).toContain("/products/BTC-USD/candles");
  });

  it("refuses a market with no reference with 400 and never calls upstream", async () => {
    const upstream = vi.fn();
    vi.stubGlobal("fetch", upstream);
    for (const market of ["NGME-PERP", "NXAU-PERP", ""]) {
      const response = await GET(request(`?range=1D&market=${market}`));
      expect(response.status).toBe(400);
    }
    expect(upstream).not.toHaveBeenCalled();
  });
});
