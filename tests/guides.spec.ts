import { expect, type APIRequestContext, test } from "@playwright/test";

const ORIGIN = { origin: "http://localhost:5173" };

async function codingLab(request: APIRequestContext) {
  const res = await request.get("/api/members/options");
  const { projects } = (await res.json()) as { projects: { id: string; name: string }[] };
  const coding = projects.find((p) => p.name === "Coding Lab");
  if (!coding) throw new Error("Coding Lab isn't in the seed");
  return coding;
}

// Projects made here are archived afterwards, even when the test fails. A child under Coding Lab would take Coding Lab
// off the list of projects people can be given, and break the other specs.
const madeProjects: string[] = [];
test.afterEach(async ({ request }) => {
  for (const id of madeProjects.splice(0)) {
    // The API takes JSON bodies only, so even an empty one says so.
    const archived = await request.post(`/api/projects/${id}/archive`, {
      headers: ORIGIN,
      data: {},
    });
    expect(archived.ok()).toBe(true);
  }
});

test("a guide written in the library shows on a task below its project, folded on a phone", async ({
  page,
  request,
}) => {
  test.setTimeout(60_000);
  const stamp = Date.now();
  const lab = await codingLab(request);
  const made = await request.post("/api/projects", {
    headers: ORIGIN,
    data: { name: `Contest prep ${stamp}`, parentId: lab.id },
  });
  const { id: childId } = (await made.json()) as { id: string };
  madeProjects.push(childId);
  const title = `How we review code ${stamp}`;

  const dialogs: string[] = [];
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });

  // Library › Guides › New, written and previewed on a laptop.
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto("/library");
  await page.getByRole("link", { name: "Guides" }).click();
  await expect(page.getByRole("heading", { name: "Guides", level: 1 })).toBeVisible();
  await page.getByRole("link", { name: "New", exact: true }).click();
  // Wait for the form: the list's "Search guides by title" box also answers to "Title".
  await expect(page.getByRole("heading", { name: "New guide" })).toBeVisible();
  await page.getByLabel("Title", { exact: true }).fill(title);
  await page.getByLabel("Where it belongs").selectOption({ label: lab.name });
  await page
    .getByRole("textbox", { name: "Guide", exact: true })
    .fill(
      [
        "## Before you start",
        "",
        "1. Pull the latest `main`",
        "2. Run **all** the tests",
        "",
        "<img src=x onerror=\"window.__pwned = 'guide'\">",
        "",
        "[sneaky](javascript:window.__pwned='link')",
      ].join("\n"),
    );
  await page.getByRole("tab", { name: "Preview" }).click();
  const preview = page.getByTestId("guide-preview");
  await expect(preview.getByRole("heading", { name: "Before you start" })).toBeVisible();
  await expect(preview.locator("strong", { hasText: "all" })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "tmp/guide-1280-preview.png" });
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue(title);
  await expect(page.getByLabel("Where it belongs")).toHaveValue(lab.id);
  await page.getByRole("button", { name: "Add guide" }).click();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await expect(page.getByTestId("guide-version")).toHaveCount(1);

  // A second save is a new version, and the first can be read again.
  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Edit guide" })).toBeVisible();
  await page
    .getByRole("textbox", { name: "Guide", exact: true })
    .fill("## Before you start\n\nAsk in #code first.");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByTestId("guide-version")).toHaveCount(2);
  await page.getByRole("button", { name: "Read v1" }).click();
  await expect(page.getByRole("button", { name: "Restore v1" })).toBeVisible();
  await page.screenshot({ path: "tmp/guide-1280-versions.png", fullPage: true });
  await page.getByRole("button", { name: "Restore v1" }).click();
  await expect(page.getByTestId("guide-version")).toHaveCount(3);

  // The library groups it under its project.
  await page.goto("/guides");
  await expect(page.getByRole("region", { name: lab.name }).getByText(title)).toBeVisible();
  await page.getByLabel("Search guides by title").fill(`review ${stamp}`);
  await expect(page.getByTestId("guide-row")).toHaveCount(1);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "tmp/guides-390-library.png" });

  // A task in the project below has no guide of its own, so it shows this one, folded on a phone.
  const task = await request.post("/api/tasks", {
    headers: ORIGIN,
    data: { projectId: childId, title: `Review PR ${stamp}` },
  });
  const { key } = (await task.json()) as { key: string };
  await page.goto(`/tasks/${key}`);
  const block = page.getByRole("region", { name: "Guide", exact: true });
  await expect(block.getByText(`from ${lab.name}`)).toBeVisible();
  const guide = block.getByTestId("task-guide");
  await expect(guide).not.toHaveAttribute("open");
  await expect(block.getByText("Pull the latest")).toBeHidden();
  await page.screenshot({ path: "tmp/taskdetail-390-guide-folded.png" });
  await block.getByText(title).click();
  await expect(block.getByText("Pull the latest")).toBeVisible();
  await page.screenshot({ path: "tmp/taskdetail-390-guide-open.png", fullPage: true });

  // None of what was typed runs.
  await expect(page.locator("[onerror], [onload]")).toHaveCount(0);
  await expect(page.locator('a[href^="javascript" i]')).toHaveCount(0);
  expect(await page.evaluate(() => (window as { __pwned?: string }).__pwned)).toBeUndefined();
  expect(dialogs).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );

  // On a laptop it starts open.
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.reload();
  await expect(
    page.getByRole("region", { name: "Guide", exact: true }).getByText("Pull the latest"),
  ).toBeVisible();

  // The new task form picks guides.
  await page.goto("/tasks/new");
  await expect(page.getByTestId("picked-guides")).toHaveText("The project's guide");
  await page.getByRole("button", { name: "Pick", exact: true }).click();
  await page.getByRole("checkbox", { name: new RegExp(title) }).check();
  await expect(page.getByTestId("picked-guides")).toHaveText(title);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "tmp/newtask-1280-guides.png" });
});
