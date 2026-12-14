import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

// Step 3.07. The cron saves how each project stood when yesterday ended; the seed saves two weeks of it, so the
// slider has days on it without running the cron here (reminders.spec.ts needs the cron not to have run yet). A project made today is greyed on that day. No design file: the past day is
// saved at 1280, light and dark, for the owner's review. Phones keep today's map only.

const ORIGIN = { origin: "http://localhost:5173" };

async function serious(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  return violations
    .filter((issue) => issue.impact === "serious" || issue.impact === "critical")
    .map((issue) => `${issue.id}: ${issue.nodes.map((node) => node.target.join(" ")).join(", ")}`);
}

test("an owner slides the map back a day and compares it with the week before", async ({
  page,
  request,
}) => {
  const name = `History desk ${Date.now()}`;
  const made = await request.post("/api/projects", {
    headers: ORIGIN,
    data: { name, status: "live" },
  });
  expect(made.status()).toBe(201);
  const { id: projectId } = (await made.json()) as { id: string };

  try {
    // Phones keep today's map only.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/map");
    await expect(page.getByRole("heading", { name: "Project map" })).toBeVisible();
    await expect(page.getByTestId("map-history")).toHaveCount(0);

    for (const scheme of ["light", "dark"] as const) {
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/map");
      await page.locator(".react-flow__node").first().waitFor();
      const day = page.getByTestId("map-history-day");
      await expect(day).toHaveText("Today");

      // One step back on the slider is yesterday, the newest saved day.
      const slider = page.getByRole("slider", { name: "Day on the map" });
      await slider.focus();
      await slider.press("ArrowLeft");
      await expect(day).not.toHaveText("Today");
      await expect(page.getByTestId("map-past-note")).toContainText("People, check-ins and tasks");
      // Overlays describe today, so they step aside.
      await expect(page.getByRole("group", { name: "Show on the map" })).toHaveCount(0);
      // The project made today wasn't there yesterday.
      const box = page.locator(".react-flow__node").filter({ hasText: name });
      await expect(box).toContainText("Not on the map yet that day");

      await page.getByText("Compare with last week").click();
      await expect(page.getByTestId("map-history-changes")).toBeVisible();

      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: `tmp/map-history-1280-${scheme}.png`, fullPage: true });
      expect(await serious(page)).toEqual([]);

      await page.getByRole("button", { name: "Back to today" }).click();
      await expect(day).toHaveText("Today");
      await expect(box).not.toContainText("Not on the map yet that day");
      await expect(page.getByRole("group", { name: "Show on the map" })).toBeVisible();
    }
  } finally {
    // Archived, so later tests see the seeded map. A write needs a JSON body.
    const archived = await request.post(`/api/projects/${projectId}/archive`, {
      headers: ORIGIN,
      data: {},
    });
    expect(archived.ok()).toBe(true);
  }
});
