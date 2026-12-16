import { test, expect } from "./support/test";
import { createWallet, expectOrderFilled, fundWallet } from "./support/actions";
import { shot } from "./support/screenshot";

test.describe("First minute: wallet, funds, a filled market long", () => {
  test("creates a wallet, gets test funds, and places a market long that fills", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(page.getByText("SOL-PERP").first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Create test wallet" })).toBeVisible();
    await shot(page, "01-arrival");

    await createWallet(page);
    await shot(page, "02-wallet-created");

    await fundWallet(page);
    await shot(page, "03-funded");

    await page.getByLabel("Amount (nUSD)").fill("200");
    await expect(page.getByRole("term").filter({ hasText: "Margin held" })).toBeVisible();

    await page.getByRole("button", { name: "Place test long", exact: true }).first().click();
    const dialog = page.getByRole("dialog", { name: "Confirm order" });
    await expect(dialog).toBeVisible();
    await shot(page, "04-confirm-first-order");
    await dialog.getByRole("button", { name: "Place test long", exact: true }).click();

    await expect(page.getByText("Confirmed", { exact: true })).toBeVisible();
    await expectOrderFilled(page);
    await shot(page, "05-filled-rail");

    await page.getByRole("tab", { name: "Positions" }).click();
    await expect(page.getByRole("tabpanel").getByText("Long", { exact: true })).toBeVisible();
    await shot(page, "06-positions");

    // Every order is confirmed, however many came before it.
    await page.getByLabel("Amount (nUSD)").fill("100");
    await page.getByRole("button", { name: "Place test long", exact: true }).first().click();
    await expect(page.getByRole("dialog", { name: "Confirm order" })).toBeVisible();
  });
});
