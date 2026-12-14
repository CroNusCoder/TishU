import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

// Step 3.02. The seeded team started weeks ago, so the cron puts last week's review together as a draft. No design
// file: the screens are saved at 390 and 1280, light and dark, for the owner's review (the no-design rule).

type Reviews = { reviews: { id: string; publishedAt: number | null }[] };

test("an owner reads last week's draft, adds notes and publishes it; a member then reads it", async ({
  page,
  request,
  browser,
}) => {
  const run = await request.get("http://localhost:8787/__scheduled?cron=*/5+*+*+*+*");
  expect(run.ok()).toBe(true);
  const list = (await (await request.get("/api/reviews")).json()) as Reviews;
  expect(list.reviews.length).toBeGreaterThan(0);
  const latest = list.reviews[0]!;

  for (const width of [390, 1280]) {
    for (const scheme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/review");
      await expect(page.getByRole("heading", { name: "Weekly review", level: 1 })).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({
        path: `tmp/weekly-review-list-${width}-${scheme}.png`,
        fullPage: true,
      });
      await page.goto(`/review/${latest.id}`);
      await expect(page.getByRole("heading", { name: /^Week of / })).toBeVisible();
      await expect(page.getByRole("region", { name: "Approved" })).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: `tmp/weekly-review-${width}-${scheme}.png`, fullPage: true });
    }
  }

  // The Team screen leads there on phones.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/team");
  await page.getByRole("link", { name: "Weekly review" }).click();
  await expect(page).toHaveURL(/\/review$/);

  if (latest.publishedAt === null) {
    await page.goto(`/review/${latest.id}`);
    await expect(page.getByText("Draft", { exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "No check-ins" })).toBeVisible();
    await page
      .getByLabel(/What you want the team to take/)
      .fill("A steady week. **Thanks** for the problem sets.");
    await page.getByRole("button", { name: "Save notes" }).click();
    await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    await page.getByRole("button", { name: "Publish now" }).click();
    await expect(page.getByText(/^Published .* by Owner\.$/)).toBeVisible();
    await expect(page.getByText("Draft", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Notes" }).locator("strong")).toHaveText(
      "Thanks",
    );
  }

  // A member sees the published review, without the owners' parts.
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport: { width: 390, height: 844 },
  });
  const member = await context.newPage();
  await signIn(member, "asha.rao@example.com");
  await member.goto("/review");
  await member.getByRole("link", { name: /–/ }).first().click();
  await expect(member.getByRole("heading", { name: /^Week of / })).toBeVisible();
  await expect(member.getByRole("region", { name: "Approved" })).toBeVisible();
  await expect(member.getByRole("region", { name: "No check-ins" })).toHaveCount(0);
  await expect(member.getByLabel(/What you want the team to take/)).toHaveCount(0);
  await context.close();
});
