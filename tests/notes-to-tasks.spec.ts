import { expect, type Page, test } from "@playwright/test";

// Step 4.04: tasks from meeting notes. Locally AI is off (no key), so these stand in for the AI with a recorded
// answer; the Worker side (names checked, quotes found, no copy of the notes kept) is tested in
// apps/worker/test/notes.test.ts.

const NOTES = [
  "Weekly sync, Monday.",
  "Asha will fix the Safari login bug by Thursday.",
  "Someone should look at the slow search page.",
  "We agreed to keep the free plan for students.",
].join("\n");

const ORIGIN = { origin: "http://localhost:5173" };

// What these make goes in a project of its own, archived afterwards, so other specs' counts in Coding Lab hold.
const madeProjects: string[] = [];

async function ids(page: Page) {
  const me = (await (await page.request.get("/api/me")).json()) as { member: { id: string } };
  const made = await page.request.post("/api/projects", {
    headers: ORIGIN,
    data: { name: `Notes test ${Date.now()}`, status: "live" },
  });
  expect(made.status()).toBe(201);
  const projectId = ((await made.json()) as { id: string }).id;
  madeProjects.push(projectId);
  return { me: me.member.id, projectId };
}

/** AI on, and a recorded answer. Returns what the page sent, and every write it made. */
async function withAi(page: Page, stamp: string) {
  const { me, projectId } = await ids(page);
  const sent: unknown[] = [];
  const writes: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === "POST" && /^\/api\/(tasks|decisions)$/.test(path)) writes.push(path);
  });
  await page.route("**/api/ai/status", (route) =>
    route.fulfill({ json: { available: true, reason: null, languages: ["en"] } }),
  );
  await page.route("**/api/ai/notes", async (route) => {
    sent.push(route.request().postDataJSON());
    await route.fulfill({
      json: {
        tasks: [
          {
            title: `Fix the Safari login bug ${stamp}`,
            assigneeId: me,
            projectId,
            day: "2027-01-07",
            time: null,
            priority: "high",
            skills: [],
            checklist: [],
            unsure: [],
            quote: "Asha will fix the Safari login bug by Thursday.",
          },
          {
            title: `Look at the slow search page ${stamp}`,
            assigneeId: null,
            projectId,
            day: null,
            time: null,
            priority: null,
            skills: [],
            checklist: [],
            unsure: [],
            quote: null,
          },
        ],
        decisions: [
          {
            title: `Keep the free plan for students ${stamp}`,
            decisionMd: "The free plan stays for students.",
            whyMd: "",
            projectId,
            decidedBy: me,
            quote: "We agreed to keep the free plan for students.",
          },
        ],
      },
    });
  });
  return { sent, writes };
}

test.describe("tasks from notes", () => {
  test.use({ viewport: { width: 1280, height: 860 } });
  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    for (const id of madeProjects.splice(0)) {
      // The API takes JSON bodies only, so even an empty one says so.
      const archived = await page.request.post(`/api/projects/${id}/archive`, {
        headers: ORIGIN,
        data: {},
      });
      expect(archived.ok()).toBe(true);
    }
  });

  test("isn't offered while AI is off", async ({ page }) => {
    await page.goto("/tasks");
    await expect(page.getByRole("heading", { name: "Tasks", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Tasks from notes" })).toHaveCount(0);
    await page.goto("/tasks/notes");
    await expect(page).toHaveURL(/\/tasks$/);
  });

  test("nothing is made until Create, and only what was ticked", async ({ page }) => {
    const stamp = String(Date.now());
    const { sent, writes } = await withAi(page, stamp);
    await page.goto("/tasks");
    await page.getByTestId("tasks-laptop").getByRole("link", { name: "Tasks from notes" }).click();
    await expect(page).toHaveURL(/\/tasks\/notes$/);
    // The notes stay out of the address.
    await page.getByLabel("Paste the notes from a meeting or a call").fill(NOTES);
    await page.getByRole("button", { name: "Find tasks" }).click();

    const first = page.getByRole("article", { name: `Fix the Safari login bug ${stamp}` });
    await expect(first).toBeVisible();
    expect(sent).toEqual([{ notes: NOTES }]);
    expect(page.url()).not.toContain("Safari");
    await expect(first.getByText("Asha will fix the Safari login bug by Thursday.")).toBeVisible();
    await expect(first.getByLabel("Due")).toHaveValue("2027-01-07");
    await expect(first.getByLabel("Priority")).toHaveValue("high");

    // A proposal that can't be traced to the notes starts unticked; decisions are opt-in.
    const second = page.getByRole("article", { name: `Look at the slow search page ${stamp}` });
    await expect(
      second.getByText("Couldn't find where this came from in the notes."),
    ).toBeVisible();
    await expect(second.getByRole("checkbox", { name: /^Create/ })).not.toBeChecked();
    const decision = page.getByRole("article", {
      name: `Keep the free plan for students ${stamp}`,
    });
    await expect(decision.getByRole("checkbox", { name: /^Record/ })).not.toBeChecked();
    await expect(page.getByRole("button", { name: "Create 1 task" })).toBeVisible();
    expect(writes).toEqual([]);

    await first.getByRole("textbox").first().fill(`Fix the Safari sign-in bug ${stamp}`);
    await decision.getByRole("checkbox", { name: /^Record/ }).check();
    await page.getByRole("button", { name: "Create 1 task and record 1 decision" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Made 1 task and recorded 1 decision." }),
    ).toBeVisible();
    expect(writes).toEqual(["/api/tasks", "/api/decisions"]);

    await page.getByRole("link", { name: "Go to tasks" }).click();
    // The phone list is in the page too, hidden at this width, so look in the laptop list.
    const list = page.getByTestId("tasks-laptop");
    await expect(list.getByText(`Fix the Safari sign-in bug ${stamp}`)).toBeVisible();
    await expect(page.getByText(`Look at the slow search page ${stamp}`)).toHaveCount(0);
  });

  // No design file: screenshots at both sizes in both themes, for the owner to approve.
  test("screenshots of the notes and the review", async ({ page }) => {
    test.setTimeout(120_000);
    await withAi(page, "");
    for (const size of [
      { name: "390", width: 390, height: 844 },
      { name: "1280", width: 1280, height: 860 },
    ]) {
      await page.setViewportSize({ width: size.width, height: size.height });
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto("/tasks/notes");
        await page.getByLabel("Paste the notes from a meeting or a call").fill(NOTES);
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: `tmp/notes-to-tasks-paste-${size.name}-${scheme}.png` });
        await page.getByRole("button", { name: "Find tasks" }).click();
        await page.getByRole("heading", { name: "Tasks", exact: true }).waitFor();
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({
          path: `tmp/notes-to-tasks-review-${size.name}-${scheme}.png`,
          fullPage: true,
        });
      }
    }
  });
});
