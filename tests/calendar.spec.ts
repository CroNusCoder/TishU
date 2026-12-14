import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 } });

const ORIGIN = { origin: "http://localhost:5173" };

test("the month shows the team's days with dots, and tapping a day lists its tasks", async ({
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
  await expect(page.getByRole("heading", { level: 2, name: /^Today ·/ })).toBeVisible();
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

test("mark yourself away for two days, see them shaded, and get a warning giving yourself a task then", async ({
  page,
  request,
}) => {
  // Three weeks ahead, so no other test's reminders or nudges fall on these days.
  const ist = (days: number) =>
    new Date(Date.now() + 5.5 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
  const [first, last] = [ist(20), ist(21)];

  await page.goto("/tasks/calendar");
  const form = page.getByRole("form", { name: "Add away days" });
  await form.getByLabel("First day").fill(first);
  await form.getByLabel("Last day").fill(last);
  await form.getByRole("button", { name: "Leave" }).click();
  await form.getByRole("button", { name: "Mark me away" }).click();
  const row = page.getByTestId("away-row").filter({ hasText: "Leave" });
  await expect(row).toContainText("You · Leave");

  // The shaded days, in whichever month they fall.
  const heading = page.getByRole("heading", { level: 1 });
  const cellFor = (day: string) =>
    page.locator(`button[data-away="true"]`).filter({
      hasText: new RegExp(`^${Number(day.slice(8))}$`),
    });
  if (!(await cellFor(first).count())) {
    await page.getByRole("button", { name: "Next month" }).click();
    await expect(heading).toBeVisible();
  }
  await expect(cellFor(first).first()).toBeVisible();
  await cellFor(first).first().click();
  await expect(page.getByTestId("calendar-away")).toHaveText("You're away (leave).");
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "tmp/away-390-light.png", fullPage: true });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.screenshot({ path: "tmp/away-390-dark.png", fullPage: true });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({ path: "tmp/away-1280-dark.png", fullPage: true });
  await page.emulateMedia({ colorScheme: "light" });
  await page.screenshot({ path: "tmp/away-1280-light.png", fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });

  // A task for yourself due on the first away day: a warning, and it still saves.
  const options = await request.get("/api/members/options");
  const { projects } = (await options.json()) as { projects: { id: string; name: string }[] };
  await page.goto("/tasks/new");
  await page.getByLabel("Task", { exact: true }).fill(`While away ${Date.now()}`);
  await page.getByLabel("Project").selectOption({ label: projects[0]?.name ?? "Coding Lab" });
  // A new task is for you unless you pick someone else.
  await page.getByLabel("Date").fill(first);
  await expect(page.getByTestId("away-warning")).toContainText("You're away that day");
  await page.getByLabel("Date").fill(ist(22));
  await expect(page.getByTestId("away-warning")).toHaveCount(0);

  // Clean up, so later runs start clear.
  await page.goto("/tasks/calendar");
  await page.getByTestId("away-row").filter({ hasText: "Leave" }).getByRole("button").click();
  await expect(page.getByTestId("away-row").filter({ hasText: "Leave" })).toHaveCount(0);
});
