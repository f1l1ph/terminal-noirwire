import type { Page } from "@playwright/test";
import { test, expect } from "./support/test";
import { fakeSim } from "./support/fakeSim";
import { expectNoHorizontalScroll } from "./support/layout";
import { shot } from "./support/screenshot";
import { PHONE } from "./support/viewports";

const LAPTOP = { width: 1280, height: 720 };
const WIDE = { width: 1920, height: 1080 };
const NO_SHOWN_PRICES = "No shown prices right now. Your order still goes to the private book.";
const ROUND_SIZES = 4;
/** The fake shows about 150 nUSD a side, so this amount is priced in full, between two round sizes. */
const WITHIN_SHOWN_DEPTH = "120";
const BEYOND_SHOWN_DEPTH = "250";

/** Keeps the run on the fake service alone: the chart falls back to the venue's own candles. */
async function withoutReferenceHistory(page: Page): Promise<void> {
  await page.route("**/api/reference-history**", (route) => route.abort());
}

/** The panel's own content; on the desktop the dock frame around it carries the same name. */
function sizePanel(page: Page) {
  return page.locator('section[aria-label="Price for your size"]');
}

function ticketLine(page: Page) {
  return page.getByRole("group", { name: "Price for your size" });
}

function amount(page: Page) {
  return page.getByLabel("Amount (nUSD)");
}

/** Under 800px tall the desktop workspace keeps this panel in a tab beside the account. */
async function openTicket(page: Page, phone: boolean): Promise<void> {
  await page.goto("/");
  if (phone) await page.getByRole("button", { name: "Trade", exact: true }).click();
  else if ((page.viewportSize()?.height ?? 0) < 800) {
    await page.getByRole("tab", { name: "Price for your size" }).click();
  }
  await expect(amount(page)).toBeVisible();
}

test.describe("Price for your size, with the house maker's prices shown", () => {
  test.beforeEach(async ({ page }) => {
    await fakeSim.allMarkets();
    await fakeSim.curves("on");
    await withoutReferenceHistory(page);
  });

  for (const viewport of [PHONE, LAPTOP, WIDE]) {
    test(`prices round sizes and the typed one at ${viewport.width}x${viewport.height}`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await openTicket(page, viewport === PHONE);

      const panel = sizePanel(page);
      await expect(panel.getByRole("row")).toHaveCount(ROUND_SIZES + 1);
      await expect(panel.locator('[aria-current="true"]')).toHaveCount(0);
      await expect(ticketLine(page)).toHaveCount(0);

      await amount(page).fill(WITHIN_SHOWN_DEPTH);
      await expect(panel.getByRole("row")).toHaveCount(ROUND_SIZES + 2);
      await expect(panel.locator('[aria-current="true"]')).toHaveCount(1);

      const line = ticketLine(page);
      await expect(line).toContainText(/^About [\d,.]+ per SOL for this size/);
      await expect(line).toContainText("Estimate from the venue's shown prices, not a guarantee.");
      await line.getByRole("button", { name: "Details" }).click();
      await expect(line.getByRole("button", { name: "Details" })).toHaveAttribute(
        "aria-expanded",
        "true",
      );
      await expect(line.getByText("Furthest price reached")).toBeVisible();
      await expectNoHorizontalScroll(page);
      await line.scrollIntoViewIfNeeded();
      await shot(page, "price-for-size");
      if (viewport === PHONE) {
        await panel.scrollIntoViewIfNeeded();
        await shot(page, "price-for-size-panel");
      }
    });
  }

  for (const { viewport, visibleRows } of [
    { viewport: WIDE, visibleRows: ROUND_SIZES + 1 },
    { viewport: LAPTOP, visibleRows: 4 },
  ]) {
    test(`shows its rows without scrolling at ${viewport.width}x${viewport.height}`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await openTicket(page, false);
      await amount(page).fill(WITHIN_SHOWN_DEPTH);

      const rows = sizePanel(page).locator("tbody tr");
      await expect(rows).toHaveCount(ROUND_SIZES + 1);
      const hidden = await rows.evaluateAll((all) =>
        all.map((row) => {
          const rect = row.getBoundingClientRect();
          let frame: HTMLElement | null = row.parentElement;
          while (frame && getComputedStyle(frame).overflowY === "visible") {
            frame = frame.parentElement;
          }
          const room = (frame ?? document.documentElement).getBoundingClientRect();
          return rect.bottom > room.bottom + 1 || rect.height > 30;
        }),
      );
      expect(hidden.filter((cut) => !cut).length).toBeGreaterThanOrEqual(visibleRows);
      expect(hidden.slice(0, visibleRows).every((cut) => !cut)).toBe(true);
    });
  }

  test("says how much of a size beyond the shown prices has one", async ({ page }) => {
    await page.setViewportSize(LAPTOP);
    await openTicket(page, false);

    await amount(page).fill(BEYOND_SHOWN_DEPTH);
    await expect(ticketLine(page)).toContainText(
      /^Only [\d,.]+ of [\d,.]+ SOL has a shown price right now\./,
    );
    await expect(sizePanel(page).locator('[aria-current="true"]')).toContainText("only");
  });

  test("tells a limit order that no shown price reaches it", async ({ page }) => {
    await page.setViewportSize(LAPTOP);
    await openTicket(page, false);

    await page.getByLabel("Order type").selectOption("limit");
    const limitPrice = page.getByLabel(/Limit price/);
    await expect(limitPrice).not.toHaveValue("");
    const farBelow = (Number(await limitPrice.inputValue()) * 0.9).toFixed(2);
    await limitPrice.fill(farBelow);
    await amount(page).fill("100");

    await expect(ticketLine(page)).toContainText(
      "No shown price reaches your limit, so it would not fill now.",
    );
  });

  test("tells a limit order past every shown price that it would fill now in full", async ({
    page,
  }) => {
    await page.setViewportSize(LAPTOP);
    await openTicket(page, false);

    await page.getByLabel("Order type").selectOption("limit");
    const limitPrice = page.getByLabel(/Limit price/);
    await expect(limitPrice).not.toHaveValue("");
    const farAbove = (Number(await limitPrice.inputValue()) * 1.05).toFixed(2);
    await limitPrice.fill(farAbove);
    await amount(page).fill("100");

    await expect(ticketLine(page)).toContainText(
      /^At the shown prices it would fill now in full, at about [\d,.]+ per SOL\./,
    );
  });
});

test.describe("Price for your size, with no shown prices", () => {
  test.beforeEach(async ({ page }) => {
    await fakeSim.allMarkets();
    await withoutReferenceHistory(page);
  });

  test("while the service publishes none, says so and leaves the ticket as it is", async ({
    page,
  }) => {
    await page.setViewportSize(LAPTOP);
    await openTicket(page, false);

    await amount(page).fill("250");
    await expect(sizePanel(page)).toContainText(NO_SHOWN_PRICES);
    await expect(sizePanel(page).getByRole("row")).toHaveCount(0);
    await expect(ticketLine(page)).toHaveCount(0);
    await page.getByText("Fills up to", { exact: true }).scrollIntoViewIfNeeded();
    await shot(page, "price-for-size-none");
  });

  test("while the shown prices are stale, treats them as none", async ({ page }) => {
    await fakeSim.curves("stale");
    await page.setViewportSize(LAPTOP);
    await openTicket(page, false);

    await amount(page).fill("250");
    await expect(sizePanel(page)).toContainText(NO_SHOWN_PRICES);
    await expect(ticketLine(page)).toHaveCount(0);
  });

  test("drops shown prices once the service stops publishing them", async ({ page }) => {
    await fakeSim.curves("on");
    await page.setViewportSize(LAPTOP);
    await openTicket(page, false);
    await amount(page).fill("250");
    await expect(ticketLine(page)).toBeVisible();

    await fakeSim.curves("off");
    await expect(sizePanel(page)).toContainText(NO_SHOWN_PRICES, { timeout: 15_000 });
    await expect(ticketLine(page)).toHaveCount(0);
  });
});
