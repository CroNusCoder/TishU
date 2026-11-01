import { expect, type APIRequestContext, test } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 } });

const ORIGIN = { origin: "http://localhost:5173" };

async function projectIds(request: APIRequestContext) {
  const res = await request.get("/api/members/options");
  const { projects } = (await res.json()) as { projects: { id: string; name: string }[] };
  const id = (name: string) => projects.find((p) => p.name === name)?.id;
  return { coding: id("Coding Lab"), contest: id("Contest portal") };
}

test("finds everything by prefix, highlights it, filters, and opens a result", async ({
  page,
  request,
}) => {
  const { coding } = await projectIds(request);
  const word = `Zzq${Date.now()}`;
  const made = await request.post("/api/tasks", {
    headers: ORIGIN,
    data: { projectId: coding, title: `Draft ${word}s for Python` },
  });
  const { id } = (await made.json()) as { id: string };
  await request.post(`/api/tasks/${id}/comments`, {
    headers: ORIGIN,
    data: { body: `Check the ${word} mix <b>please</b>` },
  });
  await request.post(`/api/tasks/${id}/files`, {
    headers: {
      ...ORIGIN,
      "content-type": "text/plain",
      "x-filename": encodeURIComponent(`notes-${word}.txt`),
    },
    data: "x",
  });
  await request.post("/api/prompts", {
    headers: ORIGIN,
    data: { title: `${word} generator`, tag: "Content", body: "Hello" },
  });

  await page.goto("/");
  await page.getByRole("link", { name: "Search" }).click();
  const box = page.getByLabel("Search everything");
  await expect(box).toBeFocused();
  await box.fill(word.toLowerCase());

  const task = page.getByTestId("search-task");
  await expect(task).toContainText(`Draft ${word}s for Python`);
  await expect(task.locator("mark")).toHaveText(word);
  await expect(page.getByTestId("search-prompt")).toContainText("generator");
  await expect(page.getByTestId("search-file")).toContainText(`notes-${word}.txt`);
  const comment = page.getByTestId("search-comment");
  await expect(comment).toContainText("Your comment on");
  // Markup in results stays text.
  await expect(comment).toContainText("<b>please</b>");
  await expect(comment.locator("b")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "All · 4" })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "tmp/search-390-light.png" });

  await page.getByRole("button", { name: "Files" }).click();
  await expect(task).toHaveCount(0);
  await expect(page.getByTestId("search-file")).toBeVisible();
  await page.getByRole("button", { name: /^All/ }).click();

  await task.click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${id}$`));
});

test("an intern can't find what's on projects they aren't on", async ({ browser, request }) => {
  const { coding, contest } = await projectIds(request);
  const word = `Yyq${Date.now()}`;
  await request.post("/api/tasks", {
    headers: ORIGIN,
    data: { projectId: coding, title: `Visible ${word}` },
  });
  await request.post("/api/tasks", {
    headers: ORIGIN,
    data: { projectId: contest, title: `Hidden ${word}` },
  });
  const created = await request.post("/api/members", {
    headers: ORIGIN,
    data: { name: `Seeker ${Date.now()}`, role: "intern", projectIds: [coding] },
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

  await page.goto("/search");
  await page.getByLabel("Search everything").fill(word);
  await expect(page.getByTestId("search-task").filter({ hasText: "Visible" })).toBeVisible();
  await expect(page.getByTestId("search-task").filter({ hasText: "Hidden" })).toHaveCount(0);

  await page.getByLabel("Search everything").fill("nothingatallmatchesthis");
  await expect(page.getByText("Nothing matches that.")).toBeVisible();
  await context.close();
});
