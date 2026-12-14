import { expect, test } from "@playwright/test";

test("the admin dashboard warns until the cron has run, on the real scheduled handler", async ({
  page,
  request,
}) => {
  await page.goto("/admin");
  const warning = page.getByText("Reminders may not be going out");
  await expect(warning).toBeVisible();

  // The address `pnpm cron` calls. It only exists because `pnpm dev` passes --test-scheduled.
  const run = await request.get("http://localhost:8787/__scheduled?cron=*/5+*+*+*+*");
  expect(run.ok()).toBe(true);

  await expect
    .poll(async () => {
      await page.reload();
      await page.getByRole("heading", { name: "Members", exact: true, level: 1 }).waitFor();
      return warning.count();
    })
    .toBe(0);
});

test("notification preferences stick, and New task offers its reminders", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/team");

  const summary = page.getByLabel("Daily summary at 9:00 AM");
  await expect(summary).toBeChecked();
  const saved = () =>
    page.waitForResponse(
      (res) => res.url().endsWith("/api/me/preferences") && res.request().method() === "PATCH",
    );
  let save = saved();
  await summary.click();
  await expect(summary).not.toBeChecked();
  expect((await save).ok()).toBe(true);
  save = saved();
  await page.getByLabel("Quiet hours start").fill("23:30");
  // Reloading before the save lands would read the old value back.
  expect((await save).ok()).toBe(true);

  await page.reload();
  await expect(summary).not.toBeChecked();
  await expect(page.getByLabel("Quiet hours start")).toHaveValue("23:30");
  await expect(page.getByLabel("Quiet hours end")).toHaveValue("07:00");
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "tmp/team-390-preferences.png", fullPage: true });

  await summary.click();
  await expect(summary).toBeChecked();
  await page.getByLabel("Quiet hours start").fill("22:00");

  await page.goto("/tasks/new");
  await expect(page.getByText("Notify you in TishU")).toBeVisible();
  await expect(page.getByLabel("When assigned")).toBeChecked();
  await expect(page.getByLabel("3 hours before deadline")).toBeChecked();
  await expect(page.getByLabel("If still not done at deadline")).toBeChecked();
});
