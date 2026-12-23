import { describe, expect, it } from "vitest";
import {
  MIN_WITNESS_COLUMN_PANEL_HEIGHT,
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

  it("gives the panels under it the rest of the column, none below the floor they keep", () => {
    for (const [width, height] of [
      [1280, 720],
      [1440, 900],
      [1920, 1080],
    ]) {
      const sizes = defaultPanelSizes(width, height);
      const column = height - 160 - sizes.accountHeight;
      expect(sizes.priceForSizeHeight + 2 * sizes.witnessColumnOtherHeight).toBeGreaterThan(
        column - 2,
      );
      expect(sizes.priceForSizeHeight + 2 * sizes.witnessColumnOtherHeight).toBeLessThan(
        column + 2,
      );
      expect(sizes.witnessColumnOtherHeight).toBeGreaterThanOrEqual(
        MIN_WITNESS_COLUMN_PANEL_HEIGHT,
      );
    }
  });
});
