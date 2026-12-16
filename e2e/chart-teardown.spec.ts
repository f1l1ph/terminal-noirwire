import { test, expect } from "./support/test";
import { settleFrames, waitForChartHistory } from "./support/chart";
import { PHONE } from "./support/viewports";

test.describe("The chart goes away without an uncaught error", () => {
  test("on a desktop, switching market rebuilds the chart", async ({ page }) => {
    await page.goto("/");
    await waitForChartHistory(page);

    await page.getByRole("button", { name: /^SOL-NUSD/ }).click();
    await expect(page.getByRole("button", { name: /^SOL-NUSD/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await waitForChartHistory(page);
    await settleFrames(page);
  });

  test.describe("on a phone", () => {
    test.use({ viewport: PHONE });

    test("leaving the Market view removes the chart", async ({ page }) => {
      await page.goto("/");
      await page.getByRole("button", { name: "Market", exact: true }).click();
      await waitForChartHistory(page);

      await page.getByRole("button", { name: "Trade", exact: true }).click();
      await expect(page.getByTestId("market-chart")).toHaveCount(0);
      await settleFrames(page);
    });
  });
});
