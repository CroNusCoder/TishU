import { expect, type Page, test } from "@playwright/test";

// Step 4.02: tasks from a sentence. Locally AI is off (no key), so these stand in for the AI with recorded drafts;
// the Worker side (lists sent, names checked, injection ignored) is tested in apps/worker/test/task-draft.test.ts.

async function ids(page: Page) {
  const me = (await (await page.request.get("/api/me")).json()) as { member: { id: string } };
  const options = await page.request.get("/api/members/options");
  const { projects } = (await options.json()) as { projects: { id: string; name: string }[] };
  return { me: me.member.id, codingLab: projects.find((p) => p.name === "Coding Lab")?.id ?? "" };
}

/** A day a few days ahead, as the form's date box shows it. */
function dayAhead(days: number) {
  const date = new Date(Date.now() + days * 86_400_000);
  return date.toISOString().slice(0, 10);
}

/** AI on, and a recorded draft for every sentence. Returns the sentences the page sent. */
async function withDraft(page: Page, title: string) {
  const { me, codingLab } = await ids(page);
  const sent: unknown[] = [];
  const day = dayAhead(4);
  await page.route("**/api/ai/status", (route) =>
    route.fulfill({ json: { available: true, reason: null } }),
  );
  await page.route("**/api/ai/task-draft", async (route) => {
    sent.push(route.request().postDataJSON());
    await route.fulfill({
      json: {
        draft: {
          title,
          assigneeId: me,
          projectId: codingLab,
          day,
          time: "17:00",
          priority: null,
          skills: [],
          checklist: ["Reproduce it on Safari", "Write a test"],
          unsure: ["priority"],
        },
      },
    });
  });
  return { sent, day, codingLab };
}

test.describe("tasks from a sentence", () => {
  test.use({ viewport: { width: 1280, height: 860 } });
  test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

  test("isn't offered while AI is off", async ({ page }) => {
    await page.goto("/tasks/new");
    await expect(page.getByLabel("Task", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Describe it in a sentence")).toHaveCount(0);
  });

  test("a sentence fills the form, an unsure field is marked, and nothing saves until Assign task", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const title = `Fix the Safari login bug ${Date.now()}`;
    const { sent, day, codingLab } = await withDraft(page, title);
    await page.goto("/tasks/new");

    const sentence = "Me to fix the Safari login bug by Friday 5pm in Coding Lab";
    await page.getByLabel("Describe it in a sentence").fill(sentence);
    await page.getByRole("button", { name: "Fill in the form" }).click();

    await expect(page.getByLabel("Task", { exact: true })).toHaveValue(title);
    expect(sent).toEqual([{ sentence }]);
    await expect(page.getByRole("combobox", { name: /^Project/ })).toHaveValue(codingLab);
    await expect(page.getByLabel("Date")).toHaveValue(day);
    await expect(page.getByLabel("Time")).toHaveValue("17:00");
    await expect(page.getByLabel("Checklist item 1", { exact: true })).toHaveValue(
      "Reproduce it on Safari",
    );
    await expect(page.getByText("The AI wasn't sure. Check this.")).toHaveCount(1);

    // Nothing is saved by the draft itself.
    const before = await page.request.get(`/api/tasks?q=${encodeURIComponent(title)}`);
    expect(JSON.stringify(await before.json())).not.toContain(title);

    await page.getByRole("button", { name: "High", exact: true }).click();
    await expect(page.getByText("The AI wasn't sure. Check this.")).toHaveCount(0);
    await page.getByRole("button", { name: "Assign task" }).click();

    await expect(page).toHaveURL(/\/tasks$/);
    await page.getByRole("link", { name: title }).first().click();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(page.getByRole("checkbox", { name: "Reproduce it on Safari" })).toBeVisible();
    await expect(page.getByRole("checkbox", { name: "Write a test" })).toBeVisible();
  });

  test("Make it a task in the capture box opens the filled-in form without saving a draft", async ({
    page,
  }) => {
    const title = `Order new chairs ${Date.now()}`;
    const { sent } = await withDraft(page, title);
    await page.goto("/tasks");
    await page.getByRole("heading", { name: "Tasks" }).first().waitFor();

    await page.keyboard.press("c");
    const dialog = page.getByRole("dialog", { name: "Quick capture" });
    await dialog.getByLabel("Capture", { exact: true }).fill("Order new chairs for the office");
    await dialog.getByRole("button", { name: "Make it a task" }).click();

    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(/\/tasks\/new\?sentence=/);
    await expect(page.getByLabel("Task", { exact: true })).toHaveValue(title);
    expect(sent).toEqual([{ sentence: "Order new chairs for the office" }]);
    const captures = await page.request.get("/api/captures");
    expect(JSON.stringify(await captures.json())).not.toContain("Order new chairs for the office");
  });

  // No design file: screenshots at both sizes in both themes, for the owner to approve.
  test("screenshots of the filled-in form", async ({ page }) => {
    test.setTimeout(90_000);
    await withDraft(page, "Fix the Safari login bug");
    for (const size of [
      { name: "390", width: 390, height: 844 },
      { name: "1280", width: 1280, height: 860 },
    ]) {
      await page.setViewportSize({ width: size.width, height: size.height });
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto("/tasks/new");
        await page
          .getByLabel("Describe it in a sentence")
          .fill("Me to fix the Safari login bug by Friday 5pm in Coding Lab");
        await page.getByRole("button", { name: "Fill in the form" }).click();
        await page.getByText("Filled in below.").waitFor();
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({
          path: `tmp/task-draft-${size.name}-${scheme}.png`,
          fullPage: true,
        });
      }
    }
  });
});
