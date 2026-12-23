import { describe, expect, it } from "vitest";
import {
  ACCOUNT_PANEL_ID,
  CHART_PANEL_ID,
  LAYOUT_STORAGE_KEY,
  LAYOUT_VERSION,
  MARKETS_PANEL_ID,
  SHORT_ARRANGEMENT_ACCOUNT_TABS,
  TICKET_PANEL_ID,
  defaultArrangement,
  shortArrangementSizes,
  MAINNET_MAIN_PANEL_IDS,
  MAINNET_MAX_TICKET_WIDTH,
  MAINNET_TOOLS_PANEL_IDS,
  MAINNET_MIN_TICKET_WIDTH,
  PANEL_IDS,
  activePanelIds,
  mainnetPanelSizes,
  MAINNET_POSITION_CARD_PANEL_HEIGHT,
  MIN_CHART_HEIGHT,
  clearStoredLayout,
  defaultPanelSizes,
  isValidStoredLayout,
  loadStoredLayout,
  parseStoredLayout,
  saveStoredLayout,
  type DockviewLayoutStorage,
} from "@/lib/layout/dockviewLayout";

function fakeStorage(initial: Record<string, string> = {}): DockviewLayoutStorage & {
  data: Record<string, string>;
} {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => (key in data ? data[key] : null),
    setItem: (key, value) => {
      data[key] = value;
    },
    removeItem: (key) => {
      delete data[key];
    },
  };
}

const validLayout = {
  grid: { root: {} },
  panels: Object.fromEntries(PANEL_IDS.map((id) => [id, {}])),
};

describe("defaultPanelSizes", () => {
  it("uses the narrow ticket width under the 1800px breakpoint", () => {
    expect(defaultPanelSizes(1440, 900).ticketWidth).toBe(340);
    expect(defaultPanelSizes(1799, 900).ticketWidth).toBe(340);
  });

  it("widens the ticket at or above 1800px", () => {
    expect(defaultPanelSizes(1800, 900).ticketWidth).toBe(380);
    expect(defaultPanelSizes(2200, 900).ticketWidth).toBe(380);
  });

  it("uses the full account height at or above 800px tall", () => {
    expect(defaultPanelSizes(1440, 800).accountHeight).toBe(240);
    expect(defaultPanelSizes(1440, 1200).accountHeight).toBe(240);
  });

  it("always returns a positive markets width and tape height", () => {
    const sizes = defaultPanelSizes(1280, 720);
    expect(sizes.marketsWidth).toBeGreaterThan(0);
    expect(sizes.tapeHeight).toBeGreaterThan(0);
  });
});

describe("defaultArrangement", () => {
  it("lays out a test build in full from 800px tall", () => {
    expect(defaultArrangement(800)).toBe("full");
    expect(defaultArrangement(900)).toBe("full");
  });

  it("uses the short arrangement under 800px tall", () => {
    expect(defaultArrangement(799)).toBe("short");
    expect(defaultArrangement(720)).toBe("short");
  });
});

describe("the short arrangement", () => {
  it("places every test build panel once: three in view, the rest as tabs behind the account", () => {
    const placed = [
      MARKETS_PANEL_ID,
      CHART_PANEL_ID,
      TICKET_PANEL_ID,
      ACCOUNT_PANEL_ID,
      ...SHORT_ARRANGEMENT_ACCOUNT_TABS,
    ];
    expect(new Set(placed).size).toBe(placed.length);
    expect([...placed].sort()).toEqual([...activePanelIds(false, false)].sort());
  });

  it("fills a 1280 by 720 window's board with the markets, the chart column and the whole-height ticket", () => {
    const board = { width: 1248, height: 560 };
    const sizes = shortArrangementSizes(1280, board);
    expect(sizes.marketsWidth + sizes.chartColumnWidth + sizes.ticketWidth).toBe(board.width);
    expect(sizes.chartHeight + sizes.accountHeight).toBe(board.height);
    expect(sizes.ticketWidth).toBe(340);
    expect(sizes.chartHeight).toBeGreaterThan(sizes.accountHeight);
  });

  it("widens the ticket at 1800px wide, as the full arrangement does", () => {
    expect(shortArrangementSizes(1920, { width: 1888, height: 620 }).ticketWidth).toBe(380);
  });

  it("gives up the account's room before the chart's floor on a very short board", () => {
    const sizes = shortArrangementSizes(1280, { width: 1248, height: 300 });
    expect(sizes.chartHeight).toBe(MIN_CHART_HEIGHT);
    expect(sizes.accountHeight).toBe(100);
  });

  it("never gives the account a negative height", () => {
    expect(shortArrangementSizes(1280, { width: 1248, height: 150 }).accountHeight).toBe(0);
  });
});

describe("isValidStoredLayout", () => {
  it("accepts a well-shaped layout carrying every known panel", () => {
    expect(isValidStoredLayout({ version: LAYOUT_VERSION, layout: validLayout }, PANEL_IDS)).toBe(
      true,
    );
  });

  it("rejects a non-object", () => {
    expect(isValidStoredLayout("nope", PANEL_IDS)).toBe(false);
    expect(isValidStoredLayout(null, PANEL_IDS)).toBe(false);
    expect(isValidStoredLayout([1, 2], PANEL_IDS)).toBe(false);
  });

  it("rejects the wrong version", () => {
    expect(
      isValidStoredLayout({ version: LAYOUT_VERSION + 1, layout: validLayout }, PANEL_IDS),
    ).toBe(false);
  });

  it("rejects a layout missing a panel that exists now", () => {
    const panels: Record<string, unknown> = { ...validLayout.panels };
    delete panels.ticket;
    const broken = { grid: validLayout.grid, panels };
    expect(isValidStoredLayout({ version: LAYOUT_VERSION, layout: broken }, PANEL_IDS)).toBe(false);
  });

  it("rejects a layout with no grid", () => {
    expect(
      isValidStoredLayout(
        { version: LAYOUT_VERSION, layout: { panels: validLayout.panels } },
        PANEL_IDS,
      ),
    ).toBe(false);
  });
});

describe("parseStoredLayout", () => {
  it("returns the inner layout for valid JSON", () => {
    const raw = JSON.stringify({ version: LAYOUT_VERSION, layout: validLayout });
    expect(parseStoredLayout(raw, PANEL_IDS)).toEqual(validLayout);
  });

  it("returns null for malformed JSON", () => {
    expect(parseStoredLayout("{not json", PANEL_IDS)).toBeNull();
  });

  it("returns null for a structurally invalid payload", () => {
    expect(parseStoredLayout(JSON.stringify({ version: LAYOUT_VERSION }), PANEL_IDS)).toBeNull();
  });
});

describe("loadStoredLayout / saveStoredLayout / clearStoredLayout", () => {
  it("round-trips through a fake storage", () => {
    const storage = fakeStorage();
    saveStoredLayout(storage, validLayout);
    expect(loadStoredLayout(storage, PANEL_IDS)).toEqual(validLayout);
    clearStoredLayout(storage);
    expect(loadStoredLayout(storage, PANEL_IDS)).toBeNull();
  });

  it("returns null with no storage (SSR) and is a no-op to save/clear", () => {
    expect(loadStoredLayout(null, PANEL_IDS)).toBeNull();
    expect(() => saveStoredLayout(null, validLayout)).not.toThrow();
    expect(() => clearStoredLayout(null)).not.toThrow();
  });

  it("returns null, and never throws, when the storage itself throws", () => {
    const throwing: DockviewLayoutStorage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    expect(loadStoredLayout(throwing, PANEL_IDS)).toBeNull();
    expect(() => saveStoredLayout(throwing, validLayout)).not.toThrow();
    expect(() => clearStoredLayout(throwing)).not.toThrow();
  });

  it("returns null for a missing key", () => {
    expect(loadStoredLayout(fakeStorage(), PANEL_IDS)).toBeNull();
  });

  it("saves under the one versioned storage key", () => {
    const storage = fakeStorage();
    saveStoredLayout(storage, validLayout);
    expect(Object.keys(storage.data)).toEqual([LAYOUT_STORAGE_KEY]);
  });
});

describe("activePanelIds", () => {
  it("keeps every panel on a test build, whatever the tools setting", () => {
    expect(activePanelIds(false, false)).toEqual(PANEL_IDS);
    expect(activePanelIds(false, true)).toEqual(PANEL_IDS);
  });

  it("holds only the chart, ticket and account on mainnet with the tools off", () => {
    expect([...activePanelIds(true, false)].sort()).toEqual(["account", "chart", "ticket"]);
  });

  it("adds the four privacy tool panels, and no markets list, with the tools on", () => {
    const ids = activePanelIds(true, true);
    expect([...ids].sort()).toEqual(
      ["account", "chart", "publicView", "tape", "ticket", "venueTiming", "witness"].sort(),
    );
    expect(ids).not.toContain("markets");
  });
});

describe("the mainnet tools group", () => {
  it("holds the four privacy tools and never the account, so the account keeps one tab row", () => {
    expect([...MAINNET_TOOLS_PANEL_IDS].sort()).toEqual(
      ["publicView", "tape", "venueTiming", "witness"].sort(),
    );
    expect(MAINNET_TOOLS_PANEL_IDS).not.toContain("account");
    expect(MAINNET_MAIN_PANEL_IDS).toEqual(["chart", "ticket", "account"]);
  });

  it("is a version-5 layout: a version-4 save with the same panels is not restored", () => {
    expect(LAYOUT_VERSION).toBe(5);
    const panels = Object.fromEntries(activePanelIds(true, true).map((id) => [id, {}]));
    const old = { version: 4, layout: { grid: { root: {} }, panels } };
    expect(isValidStoredLayout(old, activePanelIds(true, true))).toBe(false);
  });
});

describe("a saved layout from before the panel set changed", () => {
  const oldPanels = Object.fromEntries(PANEL_IDS.map((id) => [id, {}]));
  const oldLayout = { grid: { root: {} }, panels: oldPanels };

  it("is not restored on mainnet, so the removed markets and tool panels stay gone", () => {
    const raw = { version: LAYOUT_VERSION, layout: oldLayout };
    expect(isValidStoredLayout(raw, activePanelIds(true, false))).toBe(false);
    expect(isValidStoredLayout(raw, activePanelIds(true, true))).toBe(false);
  });

  it("is rejected by its old version number even when the panels match", () => {
    const raw = { version: LAYOUT_VERSION - 1, layout: oldLayout };
    expect(isValidStoredLayout(raw, PANEL_IDS)).toBe(false);
  });

  it("is restored when the saved panels are exactly the ones in use", () => {
    const panels = Object.fromEntries(activePanelIds(true, false).map((id) => [id, {}]));
    const raw = { version: LAYOUT_VERSION, layout: { grid: { root: {} }, panels } };
    expect(isValidStoredLayout(raw, activePanelIds(true, false))).toBe(true);
  });
});

describe("mainnetPanelSizes", () => {
  it("keeps the ticket column within its allowed range", () => {
    for (const width of [1024, 1440, 1800, 2560]) {
      const { ticketWidth } = mainnetPanelSizes(width, 900);
      expect(ticketWidth).toBeGreaterThanOrEqual(MAINNET_MIN_TICKET_WIDTH);
      expect(ticketWidth).toBeLessThanOrEqual(MAINNET_MAX_TICKET_WIDTH);
    }
  });

  it("leaves the chart about two thirds of the width or more at 1024 and 1440", () => {
    for (const width of [1024, 1440]) {
      const { ticketWidth } = mainnetPanelSizes(width, 900);
      expect((width - ticketWidth) / width).toBeGreaterThanOrEqual(0.62);
    }
  });

  it("fits one open position card at laptop heights and keeps the chart above its minimum", () => {
    for (const height of [768, 900, 1080]) {
      const { accountHeight } = mainnetPanelSizes(1440, height);
      expect(accountHeight).toBeGreaterThanOrEqual(MAINNET_POSITION_CARD_PANEL_HEIGHT);
      const assumedChrome = 100;
      expect(height - assumedChrome - accountHeight).toBeGreaterThanOrEqual(MIN_CHART_HEIGHT);
    }
  });

  it("shortens the account section on a short window", () => {
    expect(mainnetPanelSizes(1440, 768).accountHeight).toBeLessThan(
      mainnetPanelSizes(1440, 900).accountHeight,
    );
  });
});
