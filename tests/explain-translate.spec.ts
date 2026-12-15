import { expect, type Page, test } from "@playwright/test";

// Step 4.03: "Explain simply" and "Translate". Locally AI is off (no key), so these stand in for the AI with recorded
// answers; the Worker side (code kept byte for byte, the cache, who may ask) is tested in
// apps/worker/test/rewrite.test.ts.

const ORIGIN = { origin: "http://localhost:5173" };
const CODE = "pnpm --filter worker test";

// The task and guide go in a project of their own, archived afterwards: a second guide in Coding Lab would change
// what the guides spec expects to see on a task there.
const madeProjects: string[] = [];

async function makeTask(page: Page) {
  const made = await page.request.post("/api/projects", {
    headers: ORIGIN,
    data: { name: `Reading test ${Date.now()}`, status: "live" },
  });
  expect(made.status()).toBe(201);
  const projectId = ((await made.json()) as { id: string }).id;
  madeProjects.push(projectId);
  const task = await page.request.post("/api/tasks", {
    headers: ORIGIN,
    data: {
      projectId,
      title: `Run the worker tests ${Date.now()}`,
      details: `Run this before you push:\n\n\`\`\`bash\n${CODE}\n\`\`\``,
      doneExample: "All green in the terminal.",
      checklist: ["Tests pass"],
    },
  });
  const guide = await page.request.post("/api/guides", {
    headers: ORIGIN,
    data: { projectId, title: `Setting up ${Date.now()}`, body: "Install with `pnpm i` first." },
  });
  return {
    taskId: ((await task.json()) as { id: string }).id,
    guideId: ((await guide.json()) as { id: string }).id,
  };
}

/** AI on with three languages, and recorded answers. Returns what the page asked for. */
async function withAi(page: Page) {
  const asked: { path: string; body: unknown }[] = [];
  await page.route("**/api/ai/status", (route) =>
    route.fulfill({ json: { available: true, reason: null, languages: ["en", "hi", "ta"] } }),
  );
  await page.route(/\/api\/ai\/(explain|translate)$/, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const body = route.request().postDataJSON() as { language?: string };
    asked.push({ path, body });
    const markdown =
      body.language === "hi"
        ? `# वर्कर टेस्ट चलाएँ\n\nपुश करने से पहले यह चलाएँ:\n\n\`\`\`bash\n${CODE}\n\`\`\``
        : `1. Open a terminal.\n2. Run this command, which checks the code:\n\n\`\`\`bash\n${CODE}\n\`\`\``;
    await route.fulfill({
      json: { markdown, language: body.language ?? null, cached: false, cut: false },
    });
  });
  return asked;
}

test.describe("explain simply and translate", () => {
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
    const { taskId } = await makeTask(page);
    await page.goto(`/tasks/${taskId}`);
    await expect(page.getByText("Run this before you push:")).toBeVisible();
    await expect(page.getByRole("button", { name: "Explain simply" })).toHaveCount(0);
  });

  test("a task is explained in place of the details, and the original comes back", async ({
    page,
  }) => {
    const { taskId } = await makeTask(page);
    const asked = await withAi(page);
    await page.goto(`/tasks/${taskId}`);
    await page.getByRole("button", { name: "Explain simply" }).click();
    const result = page.getByTestId("ai-rewrite");
    await expect(result.getByRole("heading", { name: "Explained simply" })).toBeVisible();
    await expect(result.getByText("Open a terminal.")).toBeVisible();
    await expect(result.locator("code", { hasText: CODE })).toBeVisible();
    await expect(page.getByText("Run this before you push:")).toHaveCount(0);
    await expect(page.getByText("All green in the terminal.")).toHaveCount(0);
    expect(asked).toEqual([
      { path: "/api/ai/explain", body: { target: { kind: "task", id: taskId } } },
    ]);

    await result.getByRole("button", { name: "Show original" }).click();
    await expect(page.getByText("Run this before you push:")).toBeVisible();
    await expect(page.getByTestId("ai-rewrite")).toHaveCount(0);
    // Asked again, the answer already on the screen is reused.
    await page.getByRole("button", { name: "Explain simply" }).click();
    await expect(page.getByTestId("ai-rewrite")).toBeVisible();
    expect(asked).toHaveLength(1);
  });

  test("a guide is translated into a team language", async ({ page }) => {
    const { guideId } = await makeTask(page);
    const asked = await withAi(page);
    await page.goto(`/guides/${guideId}`);
    await page.getByLabel("Translate into").selectOption("hi");
    const result = page.getByTestId("ai-rewrite");
    await expect(result.getByRole("heading", { name: "In Hindi (हिन्दी)" })).toBeVisible();
    await expect(result.getByText("पुश करने से पहले यह चलाएँ:")).toBeVisible();
    await expect(page.getByTestId("guide-body")).toBeHidden();
    expect(asked).toEqual([
      {
        path: "/api/ai/translate",
        body: { target: { kind: "guide", id: guideId }, language: "hi" },
      },
    ]);
  });

  test("a reading language is offered first", async ({ page }) => {
    const { guideId } = await makeTask(page);
    await withAi(page);
    await page.goto("/team");
    const saved = page.waitForResponse(
      (res) => res.url().endsWith("/api/me/preferences") && res.request().method() === "PATCH",
    );
    await page.getByLabel("Reading language").selectOption("hi");
    expect((await saved).ok()).toBe(true);
    try {
      await page.goto(`/guides/${guideId}`);
      const buttons = page.getByRole("group", { name: "AI help with reading" }).getByRole("button");
      await expect(buttons.first()).toHaveText("Read in Hindi");
      await buttons.first().click();
      await expect(
        page.getByTestId("ai-rewrite").getByText("पुश करने से पहले यह चलाएँ:"),
      ).toBeVisible();
    } finally {
      await page.request.patch("/api/me/preferences", {
        headers: ORIGIN,
        data: { preferredLanguage: null },
      });
    }
  });

  // No design file: screenshots at both sizes in both themes, for the owner to approve.
  test("screenshots of an explained task and a translated guide", async ({ page }) => {
    test.setTimeout(120_000);
    const { taskId, guideId } = await makeTask(page);
    await withAi(page);
    for (const size of [
      { name: "390", width: 390, height: 844 },
      { name: "1280", width: 1280, height: 860 },
    ]) {
      await page.setViewportSize({ width: size.width, height: size.height });
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto(`/tasks/${taskId}`);
        await page.getByRole("button", { name: "Explain simply" }).click();
        await page.getByTestId("ai-rewrite").waitFor();
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: `tmp/explain-translate-task-${size.name}-${scheme}.png` });
        await page.goto(`/guides/${guideId}`);
        await page.getByLabel("Translate into").selectOption("hi");
        await page.getByTestId("ai-rewrite").waitFor();
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({
          path: `tmp/explain-translate-guide-${size.name}-${scheme}.png`,
          fullPage: true,
        });
      }
    }
  });
});
