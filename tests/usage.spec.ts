import { type Browser, expect, type Page, test } from "@playwright/test";
import { signIn } from "./helpers";

// Step 5.04: the owner's Plan and usage page. The seeded team is on the Team plan; the screenshots also show a free
// team that has filled a limit and a plan that has ended, with sample numbers.

async function memberPage(browser: Browser) {
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  await signIn(page, "asha.rao@example.com");
  return { context, page };
}

const GB = 1024 ** 3;

const FREE_FULL = {
  plan: "free",
  stored: "team",
  planUntil: Date.UTC(2026, 10, 30, 18, 30),
  expired: true,
  next: "team",
  limits: [
    { key: "members", used: 7, limit: 5, next: 15 },
    { key: "guests", used: 1, limit: 3, next: 30 },
    { key: "storageBytes", used: Math.round(0.42 * GB), limit: GB, next: 25 * GB },
    { key: "aiMonthlyMicros", used: 640_000, limit: 1_000_000, next: 15_000_000 },
    { key: "shareLinks", used: 0, limit: 5, next: 200 },
    { key: "mapHistoryDays", used: null, limit: 30, next: 180 },
  ],
};

async function withSample(page: Page) {
  await page.route("**/api/team/usage", (route) => route.fulfill({ json: FREE_FULL }));
}

test.describe("plan and usage", () => {
  test("the owner reaches it from the Team tab and sees each limit", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/team");
    await page.getByRole("link", { name: "Plan and usage" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Plan and usage");
    await expect(page.getByText("Team plan", { exact: true })).toBeVisible();
    for (const label of [
      "Members",
      "Guests",
      "File storage",
      "AI this month",
      "Share links",
      "Map history",
    ]) {
      await expect(page.getByRole("listitem").getByText(label, { exact: true })).toBeVisible();
    }
    // The Team plan is the biggest, so there's no next plan to show.
    await expect(page.getByText(/plan: /)).toHaveCount(0);
  });

  test("a full limit and an ended plan are said plainly", async ({ page }) => {
    await withSample(page);
    await page.goto("/admin/usage");
    await expect(page.getByText("Free plan", { exact: true })).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "plan ended" })).toContainText(
      "Nothing was removed",
    );
    await expect(page.getByText("Full. Nothing new can be added.")).toHaveCount(1);
    await expect(page.getByText("Team plan: 15")).toBeVisible();
  });

  test("a member can't open it", async ({ browser }) => {
    const { context, page } = await memberPage(browser);
    try {
      expect((await page.request.get("/api/team/usage")).status()).toBe(404);
      await page.goto("/admin/usage");
      await expect(page).not.toHaveURL(/\/admin\/usage/);
      await page.goto("/team");
      await expect(page.getByRole("link", { name: "Plan and usage" })).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  // No design file: screenshots at both sizes in both themes, with sample numbers, for the owner to approve.
  test("screenshots of the Plan and usage page", async ({ page }) => {
    test.setTimeout(90_000);
    await withSample(page);
    for (const size of [
      { name: "390", width: 390, height: 844 },
      { name: "1280", width: 1280, height: 860 },
    ]) {
      await page.setViewportSize({ width: size.width, height: size.height });
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto("/admin/usage");
        await page.getByRole("listitem").getByText("Map history").waitFor();
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: `tmp/usage-${size.name}-${scheme}.png`, fullPage: true });
      }
    }
  });
});
