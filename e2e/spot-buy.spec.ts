import { test, expect } from "./support/test";
import { createAndFundWallet, expectOrderFilled, placeOrder } from "./support/actions";
import { shot } from "./support/screenshot";

test.describe("A spot buy", () => {
  test("a filled spot buy updates the base asset balance", async ({ page }) => {
    await page.goto("/");
    await createAndFundWallet(page);

    await page.getByRole("button", { name: /^SOL-NUSD/ }).click();
    await expect(page.getByRole("button", { name: /^SOL-NUSD/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByRole("button", { name: "Buy", exact: true })).toBeVisible();

    await placeOrder(page, "200", "Place test buy");

    await expectOrderFilled(page);

    await page.getByRole("tab", { name: "Balances" }).click();
    await expect(page.getByRole("tabpanel").getByText("SOL")).toBeVisible({ timeout: 15_000 });
    await shot(page, "01-spot-filled");
  });
});
