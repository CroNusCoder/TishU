import { expect, type Page, test } from "@playwright/test";

// Step 4.05: the pre-review of handed-in work. Locally AI is off (no key), so these stand in for the AI with a
// recorded answer; who may see it, that it never moves the task and that a note can't change its shape are tested in
// apps/worker/test/pre-review.test.ts.

const ORIGIN = { origin: "http://localhost:5173" };

const PRE_REVIEW = {
  points: [
    {
      source: "checklist",
      point: "Write the sort",
      verdict: "addressed",
      evidence: "Wrote the sorting function",
    },
    { source: "checklist", point: "Test empty arrays", verdict: "unclear", evidence: null },
    { source: "checklist", point: "Update the README", verdict: "not_mentioned", evidence: null },
    { source: "done_example", point: "A link to the PR", verdict: "addressed", evidence: null },
  ],
  questions: ["Did you update the README?", "Which empty-array cases did you test?"],
};

// What these make goes in a project of its own, archived afterwards, so other specs' counts in Coding Lab hold.
const madeProjects: string[] = [];

/**
 * A task the owner made for themselves, so they both hand it in and review it: the one page shows both forms. Left
 * in "doing", or handed in when `submit` is set.
 */
async function ownTask(page: Page, submit: boolean) {
  const me = (await (await page.request.get("/api/me")).json()) as { member: { id: string } };
  const project = await page.request.post("/api/projects", {
    headers: ORIGIN,
    data: { name: `Pre-review test ${Date.now()}`, status: "live" },
  });
  expect(project.status()).toBe(201);
  const projectId = ((await project.json()) as { id: string }).id;
  madeProjects.push(projectId);
  const made = await page.request.post("/api/tasks", {
    headers: ORIGIN,
    data: {
      projectId,
      title: `Sort the arrays ${Date.now()}`,
      assigneeId: me.member.id,
      checklist: ["Write the sort", "Test empty arrays", "Update the README"],
      doneExample: "- A link to the PR",
    },
  });
  expect(made.status()).toBe(201);
  const id = ((await made.json()) as { id: string }).id;
  const doing = await page.request.patch(`/api/tasks/${id}`, {
    headers: ORIGIN,
    data: { status: "doing" },
  });
  expect(doing.ok()).toBe(true);
  if (submit) {
    const handed = await page.request.post(`/api/tasks/${id}/submit`, {
      headers: ORIGIN,
      data: { note: "Wrote the sorting function and some tests.", links: [] },
    });
    expect(handed.ok()).toBe(true);
  }
  return id;
}

async function withAi(page: Page, preReviewOwn: boolean) {
  const asked: string[] = [];
  await page.route("**/api/ai/status", (route) =>
    route.fulfill({
      json: { available: true, reason: null, languages: ["en"], preReviewOwn },
    }),
  );
  await page.route("**/api/ai/pre-review", async (route) => {
    asked.push("pre-review");
    await route.fulfill({ json: { preReview: PRE_REVIEW, round: 1 } });
  });
  await page.route("**/api/ai/pre-review/preview", async (route) => {
    asked.push("preview");
    await route.fulfill({ json: { preReview: PRE_REVIEW } });
  });
  return asked;
}

test.describe("pre-review", () => {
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

  test("isn't shown while AI is off", async ({ page }) => {
    const id = await ownTask(page, true);
    await page.goto(`/tasks/${id}`);
    await expect(page.getByRole("button", { name: "Approve" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Pre-review" })).toHaveCount(0);
  });

  test("the reviewer sees it as advice, with nothing to press, and the task stays as it was", async ({
    page,
  }) => {
    const asked = await withAi(page, false);
    const id = await ownTask(page, true);
    await page.goto(`/tasks/${id}`);
    const section = page.getByRole("region", { name: "Pre-review" });
    await expect(section).toBeVisible();
    await expect(section.getByText("AI advice")).toBeVisible();
    await expect(section.getByText("the decision is yours")).toBeVisible();
    await expect(section.getByTestId("pre-review-point")).toHaveCount(4);
    await expect(section.getByText("Not mentioned")).toBeVisible();
    await expect(section.getByText("Did you update the README?")).toBeVisible();
    await expect(section.getByRole("button")).toHaveCount(0);
    expect(asked).toEqual(["pre-review"]);
    // Approving and asking for changes stay the reviewer's.
    await expect(page.getByRole("button", { name: "Approve" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Ask for changes" })).toBeVisible();
    const task = (await (await page.request.get(`/api/tasks/${id}`)).json()) as {
      status: string;
    };
    expect(task.status).toBe("submitted");
  });

  test("check before sending is offered only when the team allows it, and sends nothing", async ({
    page,
  }) => {
    const id = await ownTask(page, false);
    await withAi(page, false);
    await page.goto(`/tasks/${id}`);
    await expect(page.getByRole("button", { name: "Hand in for review" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Check before sending" })).toHaveCount(0);

    await page.unrouteAll({ behavior: "ignoreErrors" });
    const asked = await withAi(page, true);
    const handIns: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().endsWith("/submit")) handIns.push("x");
    });
    await page.goto(`/tasks/${id}`);
    await page.getByLabel("What you did").fill("Wrote the sorting function and some tests.");
    await page.getByRole("button", { name: "Check before sending" }).click();
    const check = page.getByRole("region", { name: "Check before sending" });
    await expect(check.getByText("Nothing was sent.")).toBeVisible();
    await expect(check.getByTestId("pre-review-point")).toHaveCount(4);
    expect(asked).toEqual(["preview"]);
    expect(handIns).toEqual([]);
    // The note is still there to hand in.
    await expect(page.getByLabel("What you did")).toHaveValue(
      "Wrote the sorting function and some tests.",
    );
  });

  // No design file: screenshots at both sizes in both themes, for the owner to approve.
  test("screenshots of the reviewer's pre-review and the check before sending", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await withAi(page, true);
    const submitted = await ownTask(page, true);
    const doing = await ownTask(page, false);
    for (const size of [
      { name: "390", width: 390, height: 844 },
      { name: "1280", width: 1280, height: 860 },
    ]) {
      await page.setViewportSize({ width: size.width, height: size.height });
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto(`/tasks/${submitted}`);
        const section = page.getByRole("region", { name: "Pre-review" });
        await section.getByTestId("pre-review-point").first().waitFor();
        await section.scrollIntoViewIfNeeded();
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: `tmp/pre-review-reviewer-${size.name}-${scheme}.png` });

        await page.goto(`/tasks/${doing}`);
        await page.getByLabel("What you did").fill("Wrote the sorting function and some tests.");
        await page.getByRole("button", { name: "Check before sending" }).click();
        const check = page.getByRole("region", { name: "Check before sending" });
        await check.getByTestId("pre-review-point").first().waitFor();
        await check.scrollIntoViewIfNeeded();
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: `tmp/pre-review-check-${size.name}-${scheme}.png` });
      }
    }
  });
});
