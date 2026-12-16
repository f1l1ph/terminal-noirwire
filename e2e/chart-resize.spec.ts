import { test, expect } from "./support/test";
import { expectChartFillsContainer } from "./support/chart";
import { center, dragMouse, sashBetween } from "./support/dockview";

test.describe("The chart canvas always fills its panel", () => {
  test("after a column sash drag, a row sash drag, shrinking both back, and maximize/restore", async ({
    page,
  }) => {
    await page.goto("/");
    // The desktop workspace loads dockview through a client-only dynamic
    // import; waiting for market context text alone can race its chunk.
    await page.getByTestId("market-chart").waitFor();

    const atDefault = await expectChartFillsContainer(page);

    const marketsPanel = page.getByRole("tabpanel", { name: "Markets" });
    const chartPanel = page.getByRole("tabpanel", { name: "Chart" });
    const tapePanel = page.getByRole("tabpanel", { name: "Public tape" });

    // 1) Drag the Markets|Chart column sash left: Markets shrinks, the chart widens.
    const columnSash = await sashBetween(page, marketsPanel, chartPanel, "vertical");
    await dragMouse(page, center(columnSash), {
      x: columnSash.x + columnSash.width / 2 - 60,
      y: columnSash.y + columnSash.height / 2,
    });
    const afterColumnWiden = await expectChartFillsContainer(page);
    expect(afterColumnWiden.containerWidth).toBeGreaterThan(atDefault.containerWidth + 20);

    // 2) Drag the Chart|Public tape row sash down: the chart grows taller.
    const rowSash = await sashBetween(page, chartPanel, tapePanel, "horizontal");
    await dragMouse(page, center(rowSash), {
      x: rowSash.x + rowSash.width / 2,
      y: rowSash.y + rowSash.height / 2 + 60,
    });
    const afterRowGrow = await expectChartFillsContainer(page);
    expect(afterRowGrow.containerHeight).toBeGreaterThan(afterColumnWiden.containerHeight + 20);

    // 3) Now shrink both back: the canvas must shrink to match, never overflow its (now smaller) container.
    const columnSashAgain = await sashBetween(page, marketsPanel, chartPanel, "vertical");
    await dragMouse(page, center(columnSashAgain), {
      x: columnSashAgain.x + columnSashAgain.width / 2 + 150,
      y: columnSashAgain.y + columnSashAgain.height / 2,
    });
    const rowSashAgain = await sashBetween(page, chartPanel, tapePanel, "horizontal");
    await dragMouse(page, center(rowSashAgain), {
      x: rowSashAgain.x + rowSashAgain.width / 2,
      y: rowSashAgain.y + rowSashAgain.height / 2 - 150,
    });
    const afterShrink = await expectChartFillsContainer(page);
    expect(afterShrink.containerWidth).toBeLessThan(afterColumnWiden.containerWidth);
    expect(afterShrink.containerHeight).toBeLessThan(afterRowGrow.containerHeight);

    // 4) Maximize the Chart group: it fills nearly the whole workspace.
    const chartTab = page.getByRole("tab", { name: "Chart" });
    await chartTab.dblclick();
    const maximized = await expectChartFillsContainer(page);
    expect(maximized.containerWidth).toBeGreaterThan(afterShrink.containerWidth + 100);

    // 5) Restore: back to a Chart-column-sized container, still filled exactly.
    await chartTab.dblclick();
    const restored = await expectChartFillsContainer(page);
    expect(restored.containerWidth).toBeLessThan(maximized.containerWidth - 100);
  });
});
