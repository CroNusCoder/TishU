import { expect, type Page, test } from "@playwright/test";

// Step 4.06: ask on a task. Locally AI is off (no key), so these stand in for the AI with recorded answers; that
// answers come only from the material, who may ask and read, and that a guide's instructions aren't obeyed are tested
// in apps/worker/test/ask.test.ts. Posting the question to a person uses the real comment endpoint.

const ORIGIN = { origin: "http://localhost:5173" };

const ANSWERED = {
  answer: "Run the smoke tests in staging first, then tag it.",
  answeredFrom: "guide",
  quote: "Run the smoke tests in staging before you tag a release.",
  guideTitle: "Releases",
};

const madeProjects: string[] = [];

/** A project of its own with a guide and a task that uses it. */
async function setup(page: Page) {
  const project = await page.request.post("/api/projects", {
    headers: ORIGIN,
    data: { name: `Ask test ${Date.now()}`, status: "live" },
  });
  expect(project.status()).toBe(201);
  const projectId = ((await project.json()) as { id: string }).id;
  madeProjects.push(projectId);
  const guide = await page.request.post("/api/guides", {
    headers: ORIGIN,
    data: {
      projectId,
      title: "Releases",
      body: "Run the smoke tests in staging before you tag a release.",
    },
  });
  expect(guide.status()).toBe(201);
  const guideId = ((await guide.json()) as { id: string }).id;
  const task = await page.request.post("/api/tasks", {
    headers: ORIGIN,
    data: { projectId, title: `Ship the release ${Date.now()}`, guideIds: [guideId] },
  });
  expect(task.status()).toBe(201);
  const taskId = ((await task.json()) as { id: string }).id;
  return { taskId, guideId };
}

/** Stands in for the AI: answers the first question from the guide, says not found to the rest. */
async function withAi(page: Page, available = true) {
  const me = (await (await page.request.get("/api/me")).json()) as {
    member: { id: string; name: string };
  };
  const questions: Record<string, unknown>[] = [];
  const asked: string[] = [];
  const askWho = { id: "01HZZZZZZZZZZZZZZZZZZZZZZZ", name: "Asha Rao" };
  await page.route("**/api/ai/status", (route) =>
    route.fulfill({
      json: {
        available,
        reason: available ? null : "team_off",
        languages: ["en"],
        preReviewOwn: false,
      },
    }),
  );
  await page.route("**/api/ai/questions?*", (route) =>
    route.fulfill({ json: { questions, askWho } }),
  );
  await page.route("**/api/ai/ask", async (route) => {
    const body = route.request().postDataJSON() as { question: string };
    asked.push(body.question);
    const answered = questions.length === 0;
    const question = {
      id: `01HQ${String(questions.length).padStart(22, "0")}`,
      memberId: me.member.id,
      memberName: me.member.name,
      question: body.question,
      answer: answered ? ANSWERED.answer : null,
      answeredFrom: answered ? ANSWERED.answeredFrom : "not_found",
      quote: answered ? ANSWERED.quote : null,
      guideId: null,
      guideTitle: answered ? ANSWERED.guideTitle : null,
      at: Date.now(),
    };
    questions.unshift(question);
    await route.fulfill({ json: { question, askWho } });
  });
  return { asked, questions };
}

test.describe("ask on a task", () => {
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

  test("isn't shown while AI is off and nothing was asked", async ({ page }) => {
    const { taskId } = await setup(page);
    await page.goto(`/tasks/${taskId}`);
    await expect(page.getByRole("heading", { name: "Comments" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Questions" })).toHaveCount(0);
  });

  test("answers from the guide with its words, and offers a person when it doesn't know", async ({
    page,
  }) => {
    const { asked } = await withAi(page);
    const { taskId } = await setup(page);
    await page.goto(`/tasks/${taskId}`);
    const section = page.getByRole("region", { name: "Questions" });
    await section.getByLabel("Ask about this task").fill("What do I do before tagging?");
    await section.getByRole("button", { name: "Ask", exact: true }).click();
    const first = section.getByTestId("task-question").first();
    await expect(first.getByText(ANSWERED.answer)).toBeVisible();
    await expect(first.getByText(ANSWERED.quote)).toBeVisible();
    await expect(first.getByText('From the guide "Releases"')).toBeVisible();
    await expect(section.getByLabel("Ask about this task")).toHaveValue("");

    await section.getByLabel("Ask about this task").fill("Can I deploy on Friday?");
    await section.getByRole("button", { name: "Ask", exact: true }).click();
    const latest = section.getByTestId("task-question").first();
    await expect(latest.getByText("don't answer this")).toBeVisible();
    await latest.getByRole("button", { name: "Ask Asha Rao" }).click();
    await expect(latest.getByText("Posted as a comment for Asha Rao.")).toBeVisible();
    await expect(
      page.getByTestId("comment").filter({ hasText: "Can I deploy on Friday?" }),
    ).toHaveCount(1);
    expect(asked).toEqual(["What do I do before tagging?", "Can I deploy on Friday?"]);
  });

  test("the guide shows the questions it couldn't answer", async ({ page }) => {
    const { guideId, taskId } = await setup(page);
    await page.route("**/api/ai/guide-gaps?*", (route) =>
      route.fulfill({
        json: {
          gaps: [
            {
              id: "01HQ0000000000000000000001",
              taskId,
              taskTitle: "Ship the release",
              memberName: "Asha Rao",
              question: "Can I deploy on Friday?",
              at: Date.now(),
            },
          ],
        },
      }),
    );
    await page.goto(`/guides/${guideId}`);
    const gaps = page.getByRole("region", { name: "Questions with no answer" });
    await expect(gaps.getByTestId("guide-gap")).toHaveCount(1);
    await expect(gaps.getByText("Can I deploy on Friday?")).toBeVisible();
    await expect(gaps.getByRole("link", { name: "Ship the release" })).toBeVisible();
  });

  // No design file: screenshots at both sizes in both themes, for the owner to approve.
  test("screenshots of the questions on a task and the gaps on a guide", async ({ page }) => {
    test.setTimeout(120_000);
    await withAi(page);
    const { taskId, guideId } = await setup(page);
    await page.goto(`/tasks/${taskId}`);
    const section = page.getByRole("region", { name: "Questions" });
    for (const question of ["What do I do before tagging?", "Can I deploy on Friday?"]) {
      await section.getByLabel("Ask about this task").fill(question);
      await section.getByRole("button", { name: "Ask", exact: true }).click();
      await expect(section.getByText(question)).toBeVisible();
    }
    await page.route("**/api/ai/guide-gaps?*", (route) =>
      route.fulfill({
        json: {
          gaps: [
            {
              id: "01HQ0000000000000000000001",
              taskId,
              taskTitle: "Ship the release",
              memberName: "Asha Rao",
              question: "Can I deploy on Friday?",
              at: Date.now(),
            },
          ],
        },
      }),
    );
    for (const size of [
      { name: "390", width: 390, height: 844 },
      { name: "1280", width: 1280, height: 860 },
    ]) {
      await page.setViewportSize({ width: size.width, height: size.height });
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto(`/tasks/${taskId}`);
        const questions = page.getByRole("region", { name: "Questions" });
        await questions.getByTestId("task-question").first().waitFor();
        await questions.scrollIntoViewIfNeeded();
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: `tmp/ask-task-${size.name}-${scheme}.png` });

        await page.goto(`/guides/${guideId}`);
        const gaps = page.getByRole("region", { name: "Questions with no answer" });
        await gaps.getByTestId("guide-gap").first().waitFor();
        await gaps.scrollIntoViewIfNeeded();
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: `tmp/ask-gaps-${size.name}-${scheme}.png` });
      }
    }
  });
});
