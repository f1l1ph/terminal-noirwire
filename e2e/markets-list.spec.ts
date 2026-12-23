import type { Page } from "@playwright/test";
import { test, expect } from "./support/test";
import { createAndFundWallet } from "./support/actions";
import { fakeSim } from "./support/fakeSim";
import { expectNoHorizontalScroll } from "./support/layout";
import { shot } from "./support/screenshot";
import { PHONE } from "./support/viewports";

const LAPTOP = { width: 1280, height: 720 };
const WIDE = { width: 1920, height: 1080 };
const GROUPS = ["Crypto", "Stocks", "Index", "Metals"];

/** Keeps the run on the fake service alone: the chart falls back to the venue's own candles. */
async function withoutReferenceHistory(page: Page): Promise<void> {
  await page.route("**/api/reference-history**", (route) => route.abort());
}

test.describe("The markets list, with every market the service lists", () => {
  test.beforeEach(async ({ page }) => {
    await fakeSim.allMarkets();
    await withoutReferenceHistory(page);
  });

  for (const viewport of [LAPTOP, WIDE]) {
    test(`opens from the market name at ${viewport.width}x${viewport.height}, grouped, searchable and driven by keys`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await page.goto("/");
      await expect(page.getByTestId("market-chart")).toBeVisible();

      await page.getByRole("button", { name: "Market SOL-PERP" }).click();
      const list = page.getByRole("dialog", { name: "Choose a market" });
      await expect(list).toBeVisible();
      await expect(list.getByRole("heading")).toHaveText(GROUPS);
      await expect(list.getByRole("button")).toHaveCount(11);
      await expect(list.getByRole("button", { name: /^GME-PERP/ })).toContainText("Closed until");
      await expect(list.getByRole("searchbox", { name: "Search markets" })).toBeFocused();
      await expectNoHorizontalScroll(page);
      const box = await list.boundingBox();
      expect(box && box.y + box.height).toBeLessThanOrEqual(viewport.height);
      await shot(page, "markets-list-open");

      await page.keyboard.type("bitc");
      await expect(list.getByRole("button")).toHaveCount(1);
      await page.keyboard.press("ArrowDown");
      await expect(list.getByRole("button", { name: /^BTC-PERP/ })).toBeFocused();
      await page.keyboard.press("ArrowUp");
      await expect(list.getByRole("searchbox", { name: "Search markets" })).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(list).toHaveCount(0);
      const trigger = page.getByRole("button", { name: "Market BTC-PERP" });
      await expect(trigger).toBeFocused();

      await trigger.click();
      await expect(page.getByRole("dialog", { name: "Choose a market" })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog", { name: "Choose a market" })).toHaveCount(0);
      await expect(trigger).toBeFocused();
    });
  }

  test("closes once Tab takes focus out of it, so no control underneath is reached while it covers it", async ({
    page,
  }) => {
    await page.setViewportSize(LAPTOP);
    await page.goto("/");
    await expect(page.getByTestId("market-chart")).toBeVisible();

    const trigger = page.getByRole("button", { name: "Market SOL-PERP" });
    const list = page.getByRole("dialog", { name: "Choose a market" });
    const focusInList = () =>
      page.evaluate(
        () => document.activeElement?.closest('[aria-label="Choose a market"]') != null,
      );
    await trigger.click();
    await expect(list.getByRole("searchbox", { name: "Search markets" })).toBeFocused();
    for (let step = 0; step < 20 && (await focusInList()); step += 1) {
      await page.keyboard.press("Tab");
    }
    expect(await focusInList()).toBe(false);
    await expect(list).toHaveCount(0);

    await trigger.click();
    await list.getByRole("heading", { name: "Stocks" }).click();
    await expect(list).toBeVisible();
    expect(await focusInList()).toBe(true);
  });

  test("a closed market can be viewed, and its ticket sends no order", async ({ page }) => {
    await page.setViewportSize(LAPTOP);
    await page.goto("/");
    await createAndFundWallet(page);

    await page.getByRole("button", { name: "Market SOL-PERP" }).click();
    await page
      .getByRole("dialog", { name: "Choose a market" })
      .getByRole("button", { name: /^GME-PERP/ })
      .click();

    await expect(page.getByRole("button", { name: "Market GME-PERP" })).toBeVisible();
    const panel = page.getByRole("navigation", { name: "Markets" });
    await expect(panel.getByRole("button", { name: /^GME-PERP/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(panel.getByRole("button", { name: /^SOL-PERP/ })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await expect(page.getByTestId("market-chart")).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: /closed/i })).toBeVisible();
    await page.getByLabel("Amount (nUSD)").fill("50");
    await expect(page.getByRole("button", { name: "Market closed" })).toBeDisabled();
    await shot(page, "markets-list-closed-ticket");
  });

  test.describe("on a phone", () => {
    test.use({ viewport: PHONE });

    test("opens as a sheet from the market name, fits the screen and picks a market", async ({
      page,
    }) => {
      await page.goto("/");
      await expect(page.getByRole("button", { name: "Create test wallet" })).toBeVisible();
      await page.getByRole("button", { name: "Market SOL-PERP" }).click();
      const sheet = page.getByRole("dialog", { name: "Markets" });
      await expect(sheet).toBeVisible();
      await expect(sheet.getByRole("heading", { level: 3 })).toHaveText(GROUPS);
      await expect(sheet.getByRole("button", { name: /^SOL-PERP/ })).toBeFocused();
      await expectNoHorizontalScroll(page);
      await shot(page, "markets-list-open");

      await sheet.getByRole("searchbox", { name: "Search markets" }).fill("gold");
      await sheet.getByRole("button", { name: /^XAU-PERP/ }).click();
      await expect(sheet).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Market XAU-PERP" })).toBeVisible();
    });
  });
});

test.describe("The markets list, with a service that sends no listing fields", () => {
  test("lists the three markets plainly, with no group headings", async ({ page }) => {
    await withoutReferenceHistory(page);
    await page.goto("/");
    await page.getByRole("button", { name: "Market SOL-PERP" }).click();
    const list = page.getByRole("dialog", { name: "Choose a market" });
    await expect(list.getByRole("button")).toHaveCount(3);
    await expect(list.getByRole("heading")).toHaveCount(0);
  });
});
