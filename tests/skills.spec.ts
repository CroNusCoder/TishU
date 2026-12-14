import { type APIRequestContext, expect, test } from "@playwright/test";
import { e2eEmail, signIn } from "./helpers";

// Step 2.10. No design file, so the Team screen's skill pieces are saved at 390 and 1280, light and dark, from the
// seeded sample team (the no-design rule).

const ORIGIN = { origin: "http://localhost:5173" };

async function codingLab(request: APIRequestContext) {
  const res = await request.get("/api/members/options");
  const { projects } = (await res.json()) as { projects: { id: string; name: string }[] };
  const coding = projects.find((p) => p.name === "Coding Lab");
  if (!coding) throw new Error("Coding Lab isn't in the seed");
  return coding;
}

for (const width of [390, 1280]) {
  for (const scheme of ["light", "dark"] as const) {
    test(`the Team screen shows top skills and the skill map at ${width} ${scheme}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/team");
      const asha = page.getByTestId("team-member").filter({ hasText: "Asha Rao" });
      await expect(asha.getByTestId("top-skill").first()).toContainText(/Python · \d+/);

      const grid = page.getByTestId("skill-grid");
      await expect(grid.getByRole("columnheader", { name: "Python" })).toBeVisible();
      await expect(grid.getByRole("rowheader", { name: "Asha Rao" })).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: `tmp/skills-team-${width}-${scheme}.png`, fullPage: true });
    });
  }
}

test.describe("New task", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("skills suggest who to give it to, and the task keeps its skills", async ({ page }) => {
    const title = `Graph problems ${Date.now()}`;
    await page.goto("/tasks/new");
    await page.getByLabel("Task", { exact: true }).fill(title);
    await page.getByLabel("Project").selectOption({ label: "Coding Lab" });

    const picker = page.getByTestId("skill-picker");
    await picker.getByRole("button", { name: "+ Python" }).click();
    await page.getByLabel("Add a skill").fill("Graph theory");
    await page.getByLabel("Add a skill").press("Enter");
    await expect(picker.getByRole("listitem")).toHaveText([/Python/, /Graph theory/]);

    const suggestions = page.getByTestId("assignee-suggestions");
    const first = suggestions.getByTestId("suggestion").first();
    await expect(first).toContainText("Asha Rao");
    await expect(first).toContainText(/\d+ done in these skills/);
    await first.click();
    await expect(
      page.getByRole("button", { name: /^Asha Rao/, pressed: true }).first(),
    ).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: "tmp/skills-newtask-390-light.png", fullPage: true });

    await page.getByRole("button", { name: "Assign task" }).click();
    await expect(page).toHaveURL(/\/tasks$/);
    await page.getByRole("link", { name: title }).first().click();
    await expect(page.getByTestId("task-skills")).toContainText("Python");
    await expect(page.getByTestId("task-skills")).toContainText("Graph theory");

    // Edit: drop the new skill.
    await page.getByRole("button", { name: "More options" }).click();
    await page.getByRole("link", { name: "Edit" }).click();
    await page.getByRole("button", { name: "Remove Graph theory" }).click();
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByTestId("task-skills")).toHaveText("Python");
  });
});

test("a member sees other people's top skills without the counts, and no grid", async ({
  browser,
  request,
}) => {
  const coding = await codingLab(request);
  const created = await request.post("/api/members", {
    headers: ORIGIN,
    data: {
      name: `Skills ${Date.now()}`,
      email: e2eEmail(),
      role: "member",
      projectIds: [coding.id],
    },
  });
  expect(created.status()).toBe(201);
  const { email } = ((await created.json()) as { member: { email: string } }).member;
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  await signIn(page, email);
  await page.goto("/team");
  const asha = page.getByTestId("team-member").filter({ hasText: "Asha Rao" });
  await expect(asha.getByTestId("top-skill").first()).toHaveText("Python");
  await expect(page.getByTestId("skill-grid")).toHaveCount(0);
  await context.close();
});
