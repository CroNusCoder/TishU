import { expect, type Page, test } from "@playwright/test";
import { signIn } from "./helpers";

// Step 4.07: the risk radar. The rules, the scores and who sees what are tested in packages/shared/test/risk.test.ts
// and apps/worker/test/risk.test.ts. Here: the real endpoint finds a task made late on purpose, Home and the weekly
// review show the list, the map marks the branch, and the AI line appears only when asked for.

const ORIGIN = { origin: "http://localhost:5173" };
const DAY = 86_400_000;
const madeProjects: string[] = [];

/** A project of its own with one task three days past its deadline. */
async function lateTask(page: Page) {
  const project = await page.request.post("/api/projects", {
    headers: ORIGIN,
    data: { name: `Risk test ${Date.now()}`, status: "live" },
  });
  expect(project.status()).toBe(201);
  const projectId = ((await project.json()) as { id: string }).id;
  madeProjects.push(projectId);
  const title = `Late landing page ${Date.now()}`;
  const task = await page.request.post("/api/tasks", {
    headers: ORIGIN,
    data: { projectId, title, dueAt: Date.now() - 3 * DAY },
  });
  expect(task.status()).toBe(201);
  const taskId = ((await task.json()) as { id: string }).id;
  return { projectId, taskId, title };
}

/** A fixed radar, so the screens show the same thing whatever else the local data holds. */
async function fixedRadar(page: Page, projectId: string, taskId: string, title: string) {
  const now = Date.now();
  const task = (id: string, name: string, score: number, dueAt: number, reasons: unknown[]) => ({
    id,
    key: "TSK-42",
    title: name,
    status: "doing",
    dueAt,
    projectId,
    projectName: "Website",
    assigneeId: null,
    assigneeName: "Asha Rao",
    score,
    reasons,
  });
  await page.route("**/api/risk", (route) =>
    route.fulfill({
      json: {
        tasks: [
          task(taskId, title, 70, now - 3 * DAY, [
            { kind: "overdue", days: 3, points: 55 },
            { kind: "quiet", days: 5, points: 12 },
          ]),
          task("01HQ0000000000000000000002", "Pitch deck numbers", 38, now + 2 * DAY, [
            { kind: "behind", done: 0.25, timeUsed: 0.8, fromChecklist: true, points: 22 },
            { kind: "away", days: 2, points: 16 },
          ]),
        ],
        projects: [{ projectId, count: 2 }],
        total: 2,
      },
    }),
  );
}

async function withAi(page: Page) {
  await page.route("**/api/ai/status", (route) =>
    route.fulfill({
      json: { available: true, reason: null, languages: ["en"], preReviewOwn: false },
    }),
  );
  const asked: string[][] = [];
  await page.route("**/api/ai/risk-advice", async (route) => {
    const { taskIds } = route.request().postDataJSON() as { taskIds: string[] };
    asked.push(taskIds);
    await route.fulfill({
      json: {
        advice: [{ taskId: taskIds[0], sentence: "Ask Asha what is left and cut the FAQ." }],
      },
    });
  });
  return asked;
}

test.describe("risk radar", () => {
  test.use({ viewport: { width: 1280, height: 860 } });
  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    for (const id of madeProjects.splice(0)) {
      const archived = await page.request.post(`/api/projects/${id}/archive`, {
        headers: ORIGIN,
        data: {},
      });
      expect(archived.ok()).toBe(true);
    }
  });

  test("the server puts a task three days late on the radar, and marks its project", async ({
    page,
  }) => {
    const { projectId } = await lateTask(page);
    const res = await page.request.get("/api/risk");
    expect(res.ok()).toBe(true);
    const body = (await res.json()) as { projects: { projectId: string; count: number }[] };
    expect(body.projects).toContainEqual({ projectId, count: 1 });
  });

  test("Home lists the tasks with their reasons, and the AI line comes only on a press", async ({
    page,
  }) => {
    const { projectId, taskId, title } = await lateTask(page);
    await fixedRadar(page, projectId, taskId, title);
    const asked = await withAi(page);
    await page.goto("/");
    const radar = page.getByRole("region", { name: "At risk this week" });
    await expect(radar.getByTestId("risk-task")).toHaveCount(2);
    const first = radar.getByTestId("risk-task").first();
    await expect(first.getByRole("link", { name: title })).toBeVisible();
    await expect(first.getByText("3 days past its deadline.")).toBeVisible();
    await expect(first.getByText("No update, comment or hand-in for 5 days.")).toBeVisible();
    await expect(radar.getByTestId("risk-advice")).toHaveCount(0);
    expect(asked).toEqual([]);
    await radar.getByRole("button", { name: "Suggest next steps" }).click();
    await expect(first.getByTestId("risk-advice")).toContainText(
      "Ask Asha what is left and cut the FAQ.",
    );
    expect(asked).toEqual([[taskId, "01HQ0000000000000000000002"]]);
  });

  test("the weekly review shows it too, and the map marks the branch", async ({ page }) => {
    const { projectId, taskId, title } = await lateTask(page);
    await fixedRadar(page, projectId, taskId, title);
    await page.goto("/review");
    await expect(
      page.getByRole("region", { name: "At risk this week" }).getByTestId("risk-task"),
    ).toHaveCount(2);
    await page.goto("/map");
    await expect(
      page.getByTestId("map-risk").filter({ hasText: "2 at risk" }).first(),
    ).toBeVisible();
  });

  test("a member sees no radar", async ({ browser }) => {
    const context = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      baseURL: "http://localhost:5173",
    });
    const page = await context.newPage();
    await signIn(page, "asha.rao@example.com");
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Due soon" })).toBeVisible();
    await expect(page.getByTestId("risk-radar")).toHaveCount(0);
    await context.close();
  });

  // No design file: screenshots at both sizes in both themes, for the owner to approve.
  test("screenshots of the radar on Home", async ({ page }) => {
    test.setTimeout(120_000);
    const { projectId, taskId, title } = await lateTask(page);
    await fixedRadar(page, projectId, taskId, title);
    await withAi(page);
    for (const size of [
      { name: "390", width: 390, height: 844 },
      { name: "1280", width: 1280, height: 860 },
    ]) {
      await page.setViewportSize({ width: size.width, height: size.height });
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto("/");
        const radar = page.getByRole("region", { name: "At risk this week" });
        await radar.getByRole("button", { name: "Suggest next steps" }).click();
        await radar.getByTestId("risk-advice").waitFor();
        await radar.scrollIntoViewIfNeeded();
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: `tmp/risk-home-${size.name}-${scheme}.png` });
      }
    }
  });
});
