import AxeBuilder from "@axe-core/playwright";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { signIn } from "./helpers";

// Step 3.10: the command palette, keyboard shortcuts and saved views on Tasks.

const ORIGIN = { origin: "http://localhost:5173" };

type Task = { id: string; key: string; title: string; projectName: string };

async function someTask(page: Page, title: string) {
  const res = await page.request.get("/api/tasks?scope=everyone");
  const { tasks } = (await res.json()) as { tasks: Task[] };
  const task = tasks.find((t) => t.title === title);
  if (!task) throw new Error(`No seeded task called ${title}`);
  return task;
}

async function seriousIssues(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  return violations
    .filter((issue) => issue.impact === "serious" || issue.impact === "critical")
    .flatMap((issue) => issue.nodes.map((node) => `${issue.id}: ${node.target.join(" ")}`));
}

async function memberPage(browser: Browser) {
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport: { width: 1280, height: 860 },
  });
  const page = await context.newPage();
  await signIn(page, "asha.rao@example.com");
  return { context, page };
}

test.describe("command palette and shortcuts", () => {
  test.use({ viewport: { width: 1280, height: 860 } });

  test("finds a task by its key without the mouse", async ({ page }) => {
    const task = await someTask(page, "Fix the contest timer");
    await page.goto("/");
    await page.getByRole("heading", { name: "Due soon" }).waitFor();

    await page.keyboard.press("Control+k");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await expect(palette).toBeVisible();
    const box = palette.getByRole("combobox");
    await expect(box).toBeFocused();
    await page.keyboard.type(task.key.toLowerCase());
    const jump = palette.getByRole("group", { name: "Task with that key" }).getByRole("option");
    await expect(jump).toHaveText(new RegExp(task.title));
    // The key's own task is first, so Enter opens it.
    await expect(jump).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Enter");
    await page.waitForURL(`**/tasks/${task.id}`);
    await expect(page.getByRole("heading", { name: task.title })).toBeVisible();
    await expect(palette).toBeHidden();
  });

  test("runs commands, moves with the arrow keys, and opens a project's tasks", async ({
    page,
  }) => {
    await page.goto("/tasks");
    await page.getByRole("heading", { name: "Tasks" }).first().waitFor();

    await page.getByRole("button", { name: /Jump to/ }).click();
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await page.keyboard.type("check-in");
    await expect(palette.getByRole("option", { name: /Post check-in/ })).toBeVisible();
    await page.keyboard.press("Enter");
    await page.waitForURL("**/checkin");

    await page.keyboard.press("Control+k");
    await page.keyboard.type("contest portal");
    const project = palette.getByRole("group", { name: "Projects" }).getByRole("option").first();
    await expect(project).toContainText("Contest portal");
    // Down from the top until the project is the one picked, then open it.
    for (let i = 0; i < 20; i += 1) {
      if ((await project.getAttribute("aria-selected")) === "true") break;
      await page.keyboard.press("ArrowDown");
    }
    await expect(project).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Enter");
    await page.waitForURL(/\/tasks\?project=/);
    await expect(page.getByLabel("Project").last()).toHaveValue(/.+/);
    await expect(page.getByText("Fix the contest timer").last()).toBeVisible();

    // Esc closes it without doing anything.
    await page.keyboard.press("Control+k");
    await expect(palette).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(palette).toBeHidden();
  });

  test("single keys never fire while typing, and the ? sheet lists them", async ({ page }) => {
    await page.goto("/tasks");
    await page.getByRole("heading", { name: "Tasks" }).first().waitFor();

    const search = page.getByPlaceholder("Search tasks");
    await search.click();
    await page.keyboard.type("n?gm/");
    await expect(search).toHaveValue("n?gm/");
    await expect(page).toHaveURL(/\/tasks$/);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await search.fill("");
    await search.blur();

    await page.keyboard.press("Shift+?");
    const sheet = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect(sheet).toBeVisible();
    await expect(sheet).toContainText("Open the command palette");
    // While a dialog is open, its keys are its own.
    await page.keyboard.press("g");
    await page.keyboard.press("m");
    await expect(page).toHaveURL(/\/tasks$/);
    expect(await seriousIssues(page)).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();

    await page.keyboard.press("g");
    await page.keyboard.press("m");
    await page.waitForURL("**/map");
    await page.keyboard.press("n");
    await page.waitForURL("**/tasks/new");
    await page.getByRole("heading", { name: "New task" }).waitFor();
    // In a form, letters are just letters.
    await page.getByLabel("Task", { exact: true }).fill("g t");
    await expect(page).toHaveURL(/\/tasks\/new/);
  });

  test("a member's palette shows only what they may open, and has no axe issues", async ({
    browser,
  }) => {
    const { context, page } = await memberPage(browser);
    try {
      // Signed in, the app may still be loading its home screen: the shortcut works once it's there.
      await page.getByRole("heading", { name: "Due soon" }).waitFor();
      await page.keyboard.press("Control+k");
      const palette = page.getByRole("dialog", { name: "Command palette" });
      await expect(palette.getByRole("combobox")).toBeFocused();
      await page.keyboard.type("contest");
      // Their own search row is there once results are in; nothing from Contest portal, which isn't theirs.
      await expect(palette.getByRole("option", { name: /Search everything for/ })).toBeVisible();
      await expect(palette.getByRole("group", { name: "Tasks" })).toHaveCount(0);
      await expect(palette.getByRole("group", { name: "Projects" })).toHaveCount(0);
      await expect(palette).not.toContainText("Fix the contest timer");

      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.type("arrays");
      await expect(
        palette.getByRole("group", { name: "Tasks" }).getByRole("option").first(),
      ).toContainText("Write the arrays problem set");
      expect(await seriousIssues(page)).toEqual([]);
    } finally {
      await context.close();
    }
  });
});

test.describe("saved views", () => {
  test.use({ viewport: { width: 1280, height: 860 } });

  test("a view is personal until shared, and keeps its filters and layout", async ({
    page,
    browser,
  }) => {
    test.setTimeout(90_000);
    const stamp = Date.now();
    const mine = `Overdue lab work ${stamp}`;
    const shared = `Team list ${stamp}`;
    const made: string[] = [];
    try {
      await page.goto("/tasks");
      await page.getByRole("heading", { name: "Tasks" }).first().waitFor();
      const laptop = page.getByTestId("tasks-laptop");
      await laptop.getByLabel("Due").selectOption("overdue");
      await laptop.getByRole("button", { name: "List" }).click();
      await expect(page).toHaveURL(/due=overdue/);
      await expect(page).toHaveURL(/layout=list/);
      await expect(laptop.getByRole("region", { name: "Task list" })).toBeVisible();

      await laptop.getByRole("button", { name: "Save view" }).click();
      let dialog = page.getByRole("dialog", { name: "Save view" });
      await dialog.getByLabel("Name").fill(mine);
      await expect(dialog.getByLabel(/Share with the team/)).not.toBeChecked();
      await dialog.getByRole("button", { name: "Save view" }).click();
      await expect(dialog).toBeHidden();
      await expect(page).toHaveURL(/view=/);
      made.push(new URL(page.url()).searchParams.get("view") ?? "");

      // Back to everything, then the view brings its filters and layout back.
      await laptop.getByLabel("Saved view").selectOption("");
      await expect(page).not.toHaveURL(/due=/);
      await laptop.getByLabel("Saved view").selectOption({ label: mine });
      await expect(page).toHaveURL(/due=overdue/);
      await expect(laptop.getByLabel("Due")).toHaveValue("overdue");
      await expect(laptop.getByRole("region", { name: "Task list" })).toBeVisible();

      // A second view, shared with the team.
      await laptop.getByLabel("Due").selectOption("");
      await laptop.getByRole("button", { name: "Save view" }).click();
      dialog = page.getByRole("dialog", { name: "Save view" });
      await dialog.getByLabel("Name").fill(shared);
      await dialog.getByLabel(/Share with the team/).check();
      expect(await seriousIssues(page)).toEqual([]);
      await dialog.getByRole("button", { name: "Save view" }).click();
      await expect(dialog).toBeHidden();
      made.push(new URL(page.url()).searchParams.get("view") ?? "");

      // A member sees the shared view, not the personal one, and can't change it.
      const member = await memberPage(browser);
      try {
        await member.page.goto("/tasks");
        const theirs = member.page.getByTestId("tasks-laptop");
        const picker = theirs.getByLabel("Saved view");
        await expect(picker.locator("option", { hasText: shared })).toHaveCount(1);
        await expect(picker.locator("option", { hasText: mine })).toHaveCount(0);
        await picker.selectOption({ label: `${shared} · ${await ownerName(page)}` });
        await expect(theirs.getByRole("region", { name: "Task list" })).toBeVisible();
        await expect(theirs.getByRole("button", { name: "Edit view" })).toHaveCount(0);
        // They can save their own copy, but not share it.
        await theirs.getByRole("button", { name: "Save view" }).click();
        await expect(
          member.page.getByRole("dialog", { name: "Save view" }).getByLabel(/Share with the team/),
        ).toHaveCount(0);
      } finally {
        await member.context.close();
      }

      // The owner deletes the personal view, after a confirm step.
      await laptop.getByLabel("Saved view").selectOption({ label: mine });
      await laptop.getByRole("button", { name: "Edit view" }).click();
      dialog = page.getByRole("dialog", { name: "Edit view" });
      await dialog.getByRole("button", { name: "Delete" }).click();
      await dialog.getByRole("button", { name: "Delete view" }).click();
      await expect(dialog).toBeHidden();
      await expect(
        laptop.getByLabel("Saved view").locator("option", { hasText: mine }),
      ).toHaveCount(0);
      made.shift();
    } finally {
      for (const id of made.filter(Boolean)) {
        await page.request.delete(`/api/views/${id}`, { headers: ORIGIN });
      }
    }
  });
});

async function ownerName(page: Page) {
  const res = await page.request.get("/api/me");
  const me = (await res.json()) as { member: { name: string } };
  return me.member.name;
}

// No design file for these screens: screenshots at both sizes in both themes for the owner to approve.
test("screenshots of the palette, the shortcuts sheet and saved views", async ({ page }) => {
  test.setTimeout(120_000);
  const made = await page.request.post("/api/views", {
    headers: ORIGIN,
    data: { name: "Due this week", filters: { due: "week" }, layout: "list", shared: true },
  });
  const { id } = (await made.json()) as { id: string };
  try {
    for (const size of [
      { name: "390", width: 390, height: 844 },
      { name: "1280", width: 1280, height: 860 },
    ]) {
      await page.setViewportSize({ width: size.width, height: size.height });
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto(`/tasks?view=${id}&due=week&layout=list`);
        await page.getByRole("heading", { name: "Tasks" }).first().waitFor();
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: `tmp/views-${size.name}-${scheme}.png`, fullPage: true });

        await page.keyboard.press("Control+k");
        await page.keyboard.type("lab");
        await page
          .getByRole("dialog", { name: "Command palette" })
          .getByRole("group", { name: "Projects" })
          .waitFor();
        await page.screenshot({ path: `tmp/palette-${size.name}-${scheme}.png` });
        await page.keyboard.press("Escape");

        await page.locator("body").click({ position: { x: 5, y: 5 } });
        await page.keyboard.press("Shift+?");
        await page.getByRole("dialog", { name: "Keyboard shortcuts" }).waitFor();
        await page.screenshot({ path: `tmp/shortcuts-${size.name}-${scheme}.png` });
        await page.keyboard.press("Escape");
      }
    }
  } finally {
    await page.request.delete(`/api/views/${id}`, { headers: ORIGIN });
  }
});
