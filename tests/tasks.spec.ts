import { expect, type APIRequestContext, type Browser, test } from "@playwright/test";
import { e2eEmail, signIn } from "./helpers";

const ORIGIN = { origin: "http://localhost:5173" };

async function codingLab(request: APIRequestContext) {
  const res = await request.get("/api/members/options");
  const { projects } = (await res.json()) as { projects: { id: string; name: string }[] };
  const coding = projects.find((p) => p.name === "Coding Lab");
  if (!coding) throw new Error("Coding Lab isn't in the seed");
  return coding;
}

async function joinIntern(browser: Browser, request: APIRequestContext, projectId: string) {
  const name = `Tara ${Date.now()}`;
  const created = await request.post("/api/members", {
    headers: ORIGIN,
    data: { email: e2eEmail(), name, role: "member", projectIds: [projectId] },
  });
  const { email } = ((await created.json()) as { member: { email: string } }).member;
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  await signIn(page, email);
  await page.getByRole("heading", { name: "Due soon" }).waitFor();
  return { name, context, page };
}

test("an admin assigns a task, the intern sees it, ticks an item and replies with a mention", async ({
  browser,
  page,
  request,
}) => {
  const project = await codingLab(request);
  const intern = await joinIntern(browser, request, project.id);
  const title = `Draft 20 MCQs ${Date.now()}`;

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/tasks/new");
  await page.getByLabel("Task", { exact: true }).fill(title);
  await page.getByLabel("Details (optional)").fill("Topics: loops, lists, functions.");
  await page.getByLabel("Project").selectOption({ label: project.name });
  await page.getByRole("button", { name: intern.name }).click();
  await page.getByRole("button", { name: "Tomorrow" }).click();
  await page.getByRole("button", { name: "High" }).click();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "tmp/newtask-390-light.png" });
  await page.getByRole("button", { name: "Assign task" }).click();
  await expect(page).toHaveURL(/\/tasks$/);

  // Open it from the list and add checklist items, as the creator.
  await page.getByRole("link", { name: title }).click();
  await page.getByRole("button", { name: "+ Add item" }).click();
  for (const item of ["Loops: 5 questions", "Lists: 5 questions"]) {
    await page.getByLabel("New checklist item").fill(item);
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.getByRole("checkbox", { name: item })).toBeVisible();
  }

  // The intern sees it on Home, under this week.
  await intern.page.reload();
  const card = intern.page.getByTestId("home-task").filter({ hasText: title });
  await expect(card).toContainText("Tomorrow, 9:00 PM");
  await expect(intern.page.getByText("Later this week")).toBeVisible();
  await intern.page.evaluate(() => document.fonts.ready);
  await intern.page.screenshot({ path: "tmp/home-390-light.png" });

  await card.getByRole("link", { name: title }).click();
  await expect(intern.page.getByRole("heading", { name: title })).toBeVisible();
  // Interns see the project they're on, not the branches above it.
  await expect(intern.page.getByText("Coding Lab", { exact: true })).toBeVisible();
  await expect(intern.page.getByText("KovaanOS")).toHaveCount(0);
  await expect(intern.page.getByRole("button", { name: "More options" })).toHaveCount(0);

  // Ticking shows straight away and survives a reload.
  const item = intern.page.getByRole("checkbox", { name: "Loops: 5 questions" });
  await item.click();
  await expect(item).toBeChecked();
  await expect(intern.page.getByText("1 of 2")).toBeVisible();
  await expect(intern.page.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "50");

  // Reply with an @mention, using the picker.
  const box = intern.page.getByLabel("Write a comment");
  await box.click();
  await box.pressSequentially("@Own");
  await intern.page.getByRole("button", { name: "Owner" }).click();
  await box.pressSequentially("is the mix right? <b>bold</b>");
  await expect(box).toHaveValue("@Owner is the mix right? <b>bold</b>");
  await intern.page.getByRole("button", { name: "Send comment" }).click();
  const comment = intern.page.getByTestId("comment").last();
  await expect(comment.getByTestId("mention")).toHaveText("@Owner");
  // Markup stays text.
  await expect(comment).toContainText("is the mix right? <b>bold</b>");
  await expect(comment.locator("b", { hasText: "bold" })).toHaveCount(0);
  await intern.page.evaluate(() => document.fonts.ready);
  await intern.page.screenshot({ path: "tmp/taskdetail-390-light.png" });

  await intern.page.reload();
  await expect(intern.page.getByRole("checkbox", { name: "Loops: 5 questions" })).toBeChecked();

  // The admin sees the tick and the reply.
  await page.reload();
  await expect(page.getByRole("checkbox", { name: "Loops: 5 questions" })).toBeChecked();
  await expect(page.getByTestId("comment").last().getByTestId("mention")).toHaveText("@Owner");

  // The admin checks the work (step 1.13), so the intern hands it in from Home rather than ticking it off.
  await intern.page.goto("/");
  const handIn = intern.page.getByRole("button", { name: `Hand in: ${title}` });
  expect((await handIn.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await expect(intern.page.getByRole("button", { name: `Mark done: ${title}` })).toHaveCount(0);
  await handIn.click();
  await expect(intern.page).toHaveURL(/#review$/);
  await expect(intern.page.getByRole("button", { name: "Hand in for review" })).toBeVisible();

  await intern.context.close();
});

test("the screens that read permissions work straight after joining, with no reload", async ({
  browser,
  request,
}) => {
  const project = await codingLab(request);
  const intern = await joinIntern(browser, request, project.id);
  const failures: string[] = [];
  intern.page.on("pageerror", (error) => failures.push(error.message));

  const tabs = intern.page.getByRole("navigation", { name: "Main" });
  await tabs.getByRole("link", { name: "Library" }).click();
  await intern.page.getByRole("link", { name: /Prompts/ }).click();
  await expect(intern.page.getByRole("heading", { level: 1 })).toHaveText("Prompts");
  await expect(intern.page.getByRole("link", { name: "New", exact: true })).toBeVisible();

  await tabs.getByRole("link", { name: "Tasks" }).click();
  await intern.page.getByRole("link", { name: "New task" }).click();
  await expect(intern.page.getByRole("button", { name: "Me" })).toBeVisible();
  // An intern without the setting can only give themselves a task.
  await expect(intern.page.getByRole("button", { name: "Owner" })).toHaveCount(0);

  expect(failures).toEqual([]);
  await intern.context.close();
});

test("the tasks screen has tabs on a phone, a board on a laptop, and works in dark mode", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/tasks");
  await expect(page.getByRole("tab", { name: /In progress/ })).toBeVisible();
  await page.getByRole("tab", { name: /In progress/ }).click();
  const card = page.getByTestId("task-card").filter({ hasText: "Fix the contest timer" });
  await expect(card).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "tmp/tasks-390-light.png" });

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(overflow).toBe(false);

  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await page.screenshot({ path: "tmp/tasks-390-dark.png" });
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));

  await page.setViewportSize({ width: 1280, height: 860 });
  // The phone's tab is the status filter (step 3.10): the board shows that column until it's cleared.
  await expect(page.getByRole("region", { name: "In progress" })).toBeVisible();
  await expect(page.getByRole("region", { name: "To do" })).toHaveCount(0);
  await page.getByRole("combobox", { name: "Status" }).selectOption("");
  for (const column of ["To do", "In progress", "In review", "Done"]) {
    await expect(page.getByRole("region", { name: column })).toBeVisible();
  }
  await expect(page.getByText(/\d+ open · \d+ overdue · \d+ due today/)).toBeVisible();
  await page.getByPlaceholder("Search tasks").fill("contest");
  await expect(page.getByRole("region", { name: "In progress" })).toContainText("contest timer");
  await expect(page.getByRole("region", { name: "To do" })).not.toContainText("sensor kit");
  await page.getByPlaceholder("Search tasks").fill("");
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "tmp/tasks-1280-light.png" });
});

test("a creator can edit and archive a task, and it leaves every list", async ({
  page,
  request,
}) => {
  const project = await codingLab(request);
  const title = `Old title ${Date.now()}`;
  const made = await request.post("/api/tasks", {
    headers: ORIGIN,
    data: { projectId: project.id, title },
  });
  const { id } = (await made.json()) as { id: string };

  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto(`/tasks/${id}`);
  await page.getByRole("button", { name: "More options" }).click();
  await page.getByRole("link", { name: "Edit" }).click();
  const newTitle = `${title} renamed`;
  await page.getByLabel("Task", { exact: true }).fill(newTitle);
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("heading", { name: newTitle })).toBeVisible();

  expect(
    (await page.getByLabel("Status", { exact: true }).boundingBox())?.height,
  ).toBeGreaterThanOrEqual(44);
  // Wait for the change to be saved before reloading, or a slow run reloads the old status.
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" && response.url().includes(`/api/tasks/${id}`),
  );
  await page.getByLabel("Status", { exact: true }).selectOption({ label: "In progress" });
  expect((await saved).ok()).toBe(true);
  await expect(page.getByLabel("Status", { exact: true })).toHaveValue("doing");
  await page.reload();
  await expect(page.getByLabel("Status", { exact: true })).toHaveValue("doing");

  await page.getByRole("button", { name: "More options" }).click();
  await page.getByRole("button", { name: "Archive" }).click();
  await expect(page).toHaveURL(/\/tasks$/);
  await expect(page.getByRole("link", { name: newTitle })).toHaveCount(0);
});

test("task detail shows its key, reviewer and what done looks like, and Markdown never runs", async ({
  page,
  request,
}) => {
  const project = await codingLab(request);
  const title = `Markdown check ${Date.now()}`;
  const attacks = [
    "<script>window.__pwned = 'script'</script>",
    "<img src=x onerror=\"window.__pwned = 'onerror'\">",
    "[click me](javascript:window.__pwned='link')",
    "[tab trick](java\tscript:window.__pwned='tab')",
  ].join("\n\n");
  const made = await request.post("/api/tasks", {
    headers: ORIGIN,
    data: {
      projectId: project.id,
      title,
      details: `**Bold part** and a [safe link](https://example.com).\n\n- first\n- second\n\n${attacks}`,
      doneExample: "1. A **passing** test run\n2. A short note in the comments",
    },
  });
  const { key } = (await made.json()) as { key: string };
  expect(key).toMatch(/^[A-Z]{2,4}-\d+$/);

  const dialogs: string[] = [];
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });

  // The key works in the address too.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/tasks/${key}`);
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await expect(page.getByTestId("task-key")).toHaveText(key);
  await expect(page.locator("strong", { hasText: "Bold part" })).toBeVisible();
  await expect(page.getByRole("link", { name: "safe link" })).toHaveAttribute(
    "href",
    "https://example.com/",
  );
  await expect(page.getByRole("listitem").filter({ hasText: "second" })).toBeVisible();

  // What people typed shows as text, and none of it runs.
  // Exact text: a guide on this project may show the same trick in its own words.
  await expect(page.getByText(`<img src=x onerror="window.__pwned = 'onerror'">`)).toBeVisible();
  await expect(page.getByText("click me", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "click me" })).toHaveCount(0);
  await expect(page.locator("[onerror], [onload]")).toHaveCount(0);
  await expect(page.locator('a[href^="javascript" i], a[href*="script:" i]')).toHaveCount(0);
  expect(await page.evaluate(() => (window as { __pwned?: string }).__pwned)).toBeUndefined();
  expect(dialogs).toEqual([]);

  // What done looks like, and who reviews it.
  const example = page.getByRole("region", { name: "What done looks like" });
  await expect(example.locator("strong", { hasText: "passing" })).toBeVisible();
  await expect(example.getByRole("listitem")).toHaveCount(2);
  await expect(page.getByText("Reviewer", { exact: true })).toBeVisible();

  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "tmp/taskdetail-390-markdown.png", fullPage: true });
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.screenshot({ path: "tmp/taskdetail-1280-light.png", fullPage: true });

  // The new task form takes both, and the reviewer.
  await page.goto("/tasks/new");
  await expect(page.getByLabel("What done looks like (optional)")).toBeVisible();
  await expect(page.getByLabel("Reviewer")).toHaveValue(/.+/);
  await expect(page.getByText(/^Deadline \(IST\)$/)).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "tmp/newtask-1280-light.png" });
});

test("tasks can be filtered by project and person", async ({ page, request }) => {
  const project = await codingLab(request);
  const title = `Filter check ${Date.now()}`;
  await request.post("/api/tasks", {
    headers: ORIGIN,
    data: { projectId: project.id, title, assigneeId: null },
  });

  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto("/tasks");
  // The phone and laptop layouts each have the filters; only one is shown at a time.
  const projectFilter = page.locator('select[aria-label="Project"]:visible');
  const personFilter = page.locator('select[aria-label="Person"]:visible');
  const todo = page.getByRole("region", { name: "To do" });
  await expect(todo).toContainText(title);

  await projectFilter.selectOption({ label: project.name });
  await expect(todo).toContainText(title);
  const other = await projectFilter
    .locator("option")
    .evaluateAll(
      (options, name) =>
        options
          .map((o) => o.textContent ?? "")
          .find((n) => n && n !== name && n !== "All projects"),
      project.name,
    );
  if (other) {
    await projectFilter.selectOption({ label: other });
    await expect(todo).not.toContainText(title);
    await projectFilter.selectOption({ label: "All projects" });
  }

  await personFilter.selectOption({ label: "Nobody yet" });
  await expect(todo).toContainText(title);
  await expect(page.getByRole("region", { name: "In progress" })).not.toContainText(
    "Fix the contest timer",
  );
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "tmp/tasks-1280-filters.png" });

  // On a phone the filters sit under the tabs and nothing spills sideways.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(personFilter).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(overflow).toBe(false);
});
