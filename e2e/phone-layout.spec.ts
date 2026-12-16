import { test, expect } from "./support/test";
import { expectNoHorizontalScroll } from "./support/layout";
import { shot } from "./support/screenshot";
import { PHONE } from "./support/viewports";

test.describe("Phone layout at 390 wide", () => {
  test.use({ viewport: PHONE });

  test("no horizontal scroll, and the Trade / Market segmented control works", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Trade", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Market", exact: true })).toBeVisible();
    await shot(page, "01-trade-view");

    await expectNoHorizontalScroll(page);

    await page.getByRole("button", { name: "Market", exact: true }).click();
    await expect(page.getByTestId("market-chart")).toBeVisible();
    await shot(page, "02-market-view");

    await expectNoHorizontalScroll(page);
  });
});
