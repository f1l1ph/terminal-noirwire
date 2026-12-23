import type { Page } from "@playwright/test";
import { test, expect } from "./support/test";
import { createAndFundWallet } from "./support/actions";
import { fakeSim } from "./support/fakeSim";
import { expectNoHorizontalScroll } from "./support/layout";
import { shot } from "./support/screenshot";
import { PHONE } from "./support/viewports";

const DESKTOP_SIZES = [
  { width: 1280, height: 720 },
  { width: 1366, height: 768 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
];
const LAPTOP = DESKTOP_SIZES[0];
const SIZE_TYPED = "120";
/** The chart keeps at least this much of the window on any desktop size the workspace opens at. */
const MIN_CHART_PX = 250;

/** Keeps the run on the fake service alone: the chart falls back to the venue's own candles. */
async function withoutReferenceHistory(page: Page): Promise<void> {
  await page.route("**/api/reference-history**", (route) => route.abort());
}

function amount(page: Page) {
  return page.getByLabel("Amount (nUSD)");
}

test.describe("The default workspace, with every market listed and a size typed", () => {
  test.beforeEach(async ({ page }) => {
    await fakeSim.allMarkets();
    await fakeSim.curves("on");
    await withoutReferenceHistory(page);
  });

  for (const viewport of DESKTOP_SIZES) {
    test(`keeps the chart, the ticket down to its button and every market in reach at ${viewport.width}x${viewport.height}`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await page.goto("/");
      await createAndFundWallet(page);
      await amount(page).fill(SIZE_TYPED);

      const chart = await page.getByTestId("market-chart").boundingBox();
      expect(chart?.height ?? 0).toBeGreaterThanOrEqual(MIN_CHART_PX);
      await expect(amount(page)).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole("button", { name: "Long", exact: true })).toBeInViewport({
        ratio: 1,
      });
      const place = page.getByRole("button", { name: "Place test long", exact: true });
      await expect(place).toBeEnabled();
      await expect(place).toBeInViewport({ ratio: 1 });
      await expectNoHorizontalScroll(page);
      await shot(page, "workspace");

      const markets = page.getByRole("navigation", { name: "Markets" });
      const last = markets.getByRole("button", { name: /^XAG-PERP/ });
      await last.scrollIntoViewIfNeeded();
      await expect(last).toBeInViewport({ ratio: 1 });
      await last.click();
      await expect(page.getByRole("button", { name: "Market XAG-PERP" })).toBeInViewport({
        ratio: 1,
      });
    });
  }

  test("on a phone, keeps the ticket's button in view with a size typed", async ({ page }) => {
    await page.setViewportSize(PHONE);
    await page.goto("/");
    await page.getByRole("button", { name: "Trade", exact: true }).click();
    await createAndFundWallet(page);
    await amount(page).fill(SIZE_TYPED);

    await expect(
      page.getByRole("button", { name: "Place test long", exact: true }),
    ).toBeInViewport();
    await expectNoHorizontalScroll(page);
    await shot(page, "workspace");
  });

  test("explains funding in the market details", async ({ page }) => {
    await page.setViewportSize(LAPTOP);
    await page.goto("/");
    await page.getByRole("button", { name: "Market details" }).click();

    await expect(page.getByText(/longs pay shorts/)).toBeVisible();
    await shot(page, "market-details-funding");
  });
});

test.describe("A stock market's session, ten minutes from its next change", () => {
  test.beforeEach(async ({ page }) => {
    await fakeSim.allMarkets();
    await fakeSim.sessionsClosing();
    await withoutReferenceHistory(page);
  });

  test("the ticket says when the market closes and still takes the order", async ({ page }) => {
    await page.setViewportSize(LAPTOP);
    await page.goto("/");
    await createAndFundWallet(page);
    await page
      .getByRole("navigation", { name: "Markets" })
      .getByRole("button", { name: /^NVDA-PERP/ })
      .click();
    await expect(page.getByRole("button", { name: "Market NVDA-PERP" })).toBeVisible();
    await amount(page).fill("50");

    await expect(
      page.getByRole("status").filter({ hasText: "This market closes at" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Place test long", exact: true })).toBeEnabled();
    await shot(page, "market-closing-soon");
  });
});
