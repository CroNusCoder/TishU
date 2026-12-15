import { type Browser, expect, type Page, test } from "@playwright/test";
import { signIn } from "./helpers";

// Step 4.01: the AI use page. Locally AI is off (no key), so the real page says so; the screenshots use sample numbers.

const ORIGIN = { origin: "http://localhost:5173" };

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

const SAMPLE = {
  deploymentReady: true,
  teamEnabled: true,
  preReviewOwn: false,
  budgetMicros: 3_000_000,
  effectiveBudgetMicros: 3_000_000,
  maxBudgetMicros: 5_000_000,
  spentMicros: 1_284_000,
  languages: ["en", "hi", "ta"],
  month: { start: Date.UTC(2026, 10, 30, 18, 30), end: Date.UTC(2026, 11, 31, 18, 29, 59, 999) },
  byFeature: [
    {
      feature: "notes_to_tasks",
      calls: 14,
      inputTokens: 90_000,
      outputTokens: 40_000,
      costMicros: 1_160_000,
    },
    {
      feature: "explain",
      calls: 52,
      inputTokens: 60_000,
      outputTokens: 30_000,
      costMicros: 21_000,
    },
    {
      feature: "task_from_sentence",
      calls: 31,
      inputTokens: 25_000,
      outputTokens: 8_000,
      costMicros: 6_500,
    },
  ],
  byPerson: [
    {
      memberId: "a",
      name: "Kavya Iyer",
      calls: 40,
      inputTokens: 1,
      outputTokens: 1,
      costMicros: 900_000,
    },
    {
      memberId: "b",
      name: "Asha Rao",
      calls: 57,
      inputTokens: 1,
      outputTokens: 1,
      costMicros: 384_000,
    },
  ],
  canManage: true,
};

async function withSample(page: Page) {
  await page.route("**/api/ai", (route) =>
    route.request().method() === "GET" ? route.fulfill({ json: SAMPLE }) : route.fallback(),
  );
}

test.describe("AI use", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

  test("says when the server has no AI set up, and the owner can still set the switch and budget", async ({
    page,
  }) => {
    await page.goto("/team");
    await page.getByRole("link", { name: "AI use" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("AI use");
    await expect(page.getByRole("status")).toContainText("AI isn't set up on this server yet");
    await expect(page.getByText("No AI use yet this month.").first()).toBeVisible();

    const toggle = page.getByRole("checkbox", { name: "AI features for this team" });
    const wasOn = await toggle.isChecked();
    try {
      await toggle.click();
      await expect(toggle).toBeChecked({ checked: !wasOn });

      const budget = page.getByRole("spinbutton", { name: /Monthly budget/ });
      await budget.fill("2.5");
      await page.getByRole("button", { name: "Save" }).click();
      await expect(budget).toHaveValue("2.50");
    } finally {
      await page.request.patch("/api/ai", {
        headers: ORIGIN,
        data: { enabled: wasOn, monthlyBudgetUsd: null },
      });
    }
  });

  test("a member can't open it", async ({ browser }) => {
    const { context, page } = await memberPage(browser);
    try {
      const res = await page.request.get("/api/ai");
      expect(res.status()).toBe(404);
      await page.goto("/admin/ai");
      await expect(page).not.toHaveURL(/\/admin\/ai/);
      const status = await (await page.request.get("/api/ai/status")).json();
      // A member may use AI, so they're told the team's languages even while it's off.
      expect(status).toMatchObject({ available: false, reason: "off" });
    } finally {
      await context.close();
    }
  });

  // No design file: screenshots at both sizes in both themes, with sample numbers, for the owner to approve.
  test("screenshots of the AI use page", async ({ page }) => {
    test.setTimeout(90_000);
    await withSample(page);
    for (const size of [
      { name: "390", width: 390, height: 844 },
      { name: "1280", width: 1280, height: 860 },
    ]) {
      await page.setViewportSize({ width: size.width, height: size.height });
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto("/admin/ai");
        await page.getByText("Notes to tasks").waitFor();
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: `tmp/ai-use-${size.name}-${scheme}.png`, fullPage: true });
      }
    }
  });
});
