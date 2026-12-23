import { describe, expect, it } from "vitest";
import {
  PANEL_TITLES,
  PRICE_FOR_SIZE_PANEL_ID,
  activePanelIds,
  defaultPanelSizes,
} from "@/lib/layout/dockviewLayout";

describe("the price for your size panel in the desktop workspace", () => {
  it("is part of every test build's workspace, under its own name", () => {
    expect(activePanelIds(false, false)).toContain(PRICE_FOR_SIZE_PANEL_ID);
    expect(PANEL_TITLES[PRICE_FOR_SIZE_PANEL_ID]).toBe("Price for your size");
  });

  it("leaves the real-money workspace as it is, tools on or off", () => {
    expect(activePanelIds(true, false)).not.toContain(PRICE_FOR_SIZE_PANEL_ID);
    expect(activePanelIds(true, true)).not.toContain(PRICE_FOR_SIZE_PANEL_ID);
  });

  it("starts shorter on a short window, so the witness rail under it keeps room", () => {
    const tall = defaultPanelSizes(1440, 900).priceForSizeHeight;
    const short = defaultPanelSizes(1280, 720).priceForSizeHeight;
    expect(short).toBeGreaterThan(0);
    expect(short).toBeLessThan(tall);
  });
});
