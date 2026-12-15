import { expect, type Page, test } from "@playwright/test";

// Step 5.02. Email is off on this machine (no provider set), so nothing is sent from here: the worker tests cover
// sending with a stand-in. These check the screens. The unsubscribe page has no design file, so it is saved at 390 and
// 1280, light and dark, from sample data (the no-design rule).

const SIZES = [
  { name: "390", width: 390, height: 844 },
  { name: "1280", width: 1280, height: 900 },
] as const;

async function shots(page: Page, name: string, fullPage = false) {
  for (const size of SIZES) {
    await page.setViewportSize({ width: size.width, height: size.height });
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: `tmp/${name}-${size.name}-${scheme}.png`, fullPage });
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
}

test("the email choices start off and stick", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/team");
  const summary = page.getByLabel("Email me the daily summary");
  const review = page.getByLabel("Email me when the weekly review is ready");
  await expect(summary).not.toBeChecked();
  await expect(review).not.toBeChecked();
  // The seeded team keeps India time.
  await expect(page.getByText("Quiet hours (IST)")).toBeVisible();

  const saved = () =>
    page.waitForResponse(
      (res) => res.url().endsWith("/api/me/preferences") && res.request().method() === "PATCH",
    );
  let save = saved();
  await summary.click();
  expect((await save).ok()).toBe(true);
  await page.reload();
  await expect(summary).toBeChecked();
  await expect(review).not.toBeChecked();

  await summary.scrollIntoViewIfNeeded();
  await shots(page, "email-preferences", true);

  save = saved();
  await summary.click();
  expect((await save).ok()).toBe(true);
  await expect(summary).not.toBeChecked();
});

test("with email off, the members list offers no Resend invite", async ({ page }) => {
  await page.goto("/admin");
  await page.getByRole("heading", { name: "Members", exact: true, level: 1 }).waitFor();
  await expect(page.getByTestId("member-row").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Resend invite" })).toHaveCount(0);
});

test.describe("the unsubscribe page", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("works signed out and says when a link isn't one of ours", async ({ page }) => {
    await page.goto(`/unsubscribe/${"A".repeat(43)}`);
    await expect(page).toHaveURL(/\/unsubscribe\//);
    await expect(page.getByTestId("unsubscribe-result")).toContainText("couldn't find this link");
  });

  test("asks first, then turns the email off", async ({ page }) => {
    // Sample data: a real link needs an email that was sent, and nothing is sent on this machine.
    let off = false;
    await page.route("**/api/email/unsubscribe/*", (route) =>
      route.request().method() === "POST"
        ? ((off = true), route.fulfill({ json: { ok: true, kind: "summary" } }))
        : route.fulfill({ json: { kind: "summary", off } }),
    );
    await page.goto(`/unsubscribe/${"B".repeat(43)}`);
    await expect(page.getByText("Stop getting the daily summary by email?")).toBeVisible();
    await shots(page, "unsubscribe-confirm");

    await page.getByRole("button", { name: "Stop these emails" }).click();
    await expect(page.getByTestId("unsubscribe-result")).toContainText(
      "You won't get the daily summary by email any more",
    );
    expect(off).toBe(true);
    await shots(page, "unsubscribe-done");

    // The link again, once it's off: no button.
    await page.reload();
    await expect(page.getByTestId("unsubscribe-result")).toBeVisible();
    await expect(page.getByRole("button", { name: "Stop these emails" })).toHaveCount(0);
  });
});
