import { expect, test } from "@playwright/test";

test("the page shows the API health result", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("health")).toHaveText("API ok: true");
});
