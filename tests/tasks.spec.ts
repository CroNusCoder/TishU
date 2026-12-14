import { expect, type APIRequestContext, type Browser, test } from "@playwright/test";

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
    data: { name, role: "intern", projectIds: [projectId] },
  });
  const { code } = (await created.json()) as { code: string };
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  await page.goto("/join");
  await page.getByLabel("Team code").fill("KOVAAN-4821");
  await page.getByLabel("Your member code").fill(code);
  await page.getByRole("button", { name: "Join team" }).click();
  await page.getByRole("link", { name: "See my tasks" }).click();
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

  // The intern marks it done from Home, and it leaves the list.
  await intern.page.goto("/");
  const doneButton = intern.page.getByRole("button", { name: `Mark done: ${title}` });
  expect((await doneButton.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await doneButton.click();
  await expect(intern.page.getByTestId("home-task").filter({ hasText: title })).toHaveCount(0);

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
  for (const column of ["To do", "In progress", "Done"]) {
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
  await page.getByLabel("Status", { exact: true }).selectOption({ label: "In progress" });
  await expect(page.getByLabel("Status", { exact: true })).toHaveValue("doing");
  await page.reload();
  await expect(page.getByLabel("Status", { exact: true })).toHaveValue("doing");

  await page.getByRole("button", { name: "More options" }).click();
  await page.getByRole("button", { name: "Archive" }).click();
  await expect(page).toHaveURL(/\/tasks$/);
  await expect(page.getByRole("link", { name: newTitle })).toHaveCount(0);
});
