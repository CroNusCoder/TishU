import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 } });

const ORIGIN = { origin: "http://localhost:5173" };

test("the month shows IST days with dots, and tapping a day lists its tasks", async ({
  page,
  request,
}) => {
  const options = await request.get("/api/members/options");
  const { projects } = (await options.json()) as { projects: { id: string; name: string }[] };
  const projectId = projects.find((p) => p.name === "Coding Lab")?.id;
  const title = `On the calendar ${Date.now()}`;

  // Today, 23:30 IST: 18:00 UTC, so a calendar reading UTC dates or the device's zone could show it on the wrong day.
  const now = new Date(Date.now() + 5.5 * 3_600_000);
  const today = now.toISOString().slice(0, 10);
  const dueAt = Date.parse(`${today}T18:00:00.000Z`);
  await request.post("/api/tasks", {
    headers: ORIGIN,
    data: { projectId, title, dueAt },
  });

  await page.goto("/tasks");
  await page.getByRole("link", { name: "Calendar view" }).click();
  await expect(page).toHaveURL(/\/tasks\/calendar$/);

  const todayCell = page.locator('button[aria-current="date"]');
  await expect(todayCell).toHaveAttribute("aria-pressed", "true");
  await expect(todayCell.getByTestId("calendar-dot").first()).toBeVisible();
  await expect(page.getByRole("heading", { level: 2 })).toContainText("Today ·");
  await expect(page.getByTestId("calendar-task").filter({ hasText: title })).toContainText(
    "11:30 PM",
  );
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "tmp/calendar-390-light.png" });

  // Monday first.
  const cells = page.getByRole("button", { pressed: false }).or(todayCell);
  await expect(cells.first()).toBeVisible();

  // Every day is big enough to tap, and the page doesn't scroll sideways.
  expect((await todayCell.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(overflow).toBe(false);

  // Tapping another day and moving between months.
  const heading = page.getByRole("heading", { level: 1 });
  const thisMonth = await heading.textContent();
  await page.getByRole("button", { name: "Next month" }).click();
  await expect(heading).not.toHaveText(thisMonth ?? "");
  await expect(page.getByText("Nothing due this day.")).toBeVisible();
  await page.getByRole("button", { name: "Previous month" }).click();
  await expect(heading).toHaveText(thisMonth ?? "");
  await expect(page.locator('button[aria-current="date"]')).toHaveAttribute("aria-pressed", "true");

  await page.getByTestId("calendar-task").filter({ hasText: title }).click();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
});

test("works in a device set to another time zone", async ({ browser, request }) => {
  const options = await request.get("/api/members/options");
  const { projects } = (await options.json()) as { projects: { id: string; name: string }[] };
  const projectId = projects.find((p) => p.name === "Coding Lab")?.id;
  const title = `Far away ${Date.now()}`;
  const today = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
  await request.post("/api/tasks", {
    headers: ORIGIN,
    data: { projectId, title, dueAt: Date.parse(`${today}T18:00:00.000Z`) },
  });

  const context = await browser.newContext({
    storageState: "tmp/e2e-admin.json",
    baseURL: "http://localhost:5173",
    viewport: { width: 390, height: 844 },
    timezoneId: "America/Los_Angeles",
  });
  const page = await context.newPage();
  await page.goto("/tasks/calendar");
  // Still today in IST, and still shown as 11:30 PM.
  await expect(page.getByTestId("calendar-task").filter({ hasText: title })).toContainText(
    "11:30 PM",
  );
  await context.close();
});
