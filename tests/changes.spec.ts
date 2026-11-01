import { expect, test } from "@playwright/test";

const ORIGIN = { origin: "http://localhost:5173" };

test("a change in one browser shows in another within 30 seconds, and nothing refetches until then", async ({
  browser,
  request,
}) => {
  test.setTimeout(120_000);

  const options = await request.get("/api/members/options");
  const { projects } = (await options.json()) as { projects: { id: string; name: string }[] };
  const projectId = projects.find((p) => p.name === "Coding Lab")?.id;

  const created = await request.post("/api/members", {
    headers: ORIGIN,
    data: { name: `Watcher ${Date.now()}`, role: "intern", projectIds: [projectId] },
  });
  const { code, member } = (await created.json()) as { code: string; member: { id: string } };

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

  let homeLoads = 0;
  page.on("request", (r) => {
    if (r.url().endsWith("/api/home")) homeLoads += 1;
  });
  const nextPoll = () =>
    page.waitForResponse((r) => r.url().includes("/api/changes"), { timeout: 40_000 });

  // A poll that finds nothing changed refetches nothing.
  const quiet = await (await nextPoll()).json();
  expect(quiet.changed).toBe(false);
  expect(homeLoads).toBe(0);

  const title = `Live update ${Date.now()}`;
  const made = await request.post("/api/tasks", {
    headers: ORIGIN,
    data: {
      projectId,
      title,
      assigneeId: member.id,
      dueAt: Date.now() + 86_400_000,
    },
  });
  expect(made.status()).toBe(201);

  const startedAt = Date.now();
  await expect(page.getByRole("link", { name: title })).toBeVisible({ timeout: 31_000 });
  expect(Date.now() - startedAt).toBeLessThan(31_000);
  expect(homeLoads).toBeGreaterThan(0);

  await context.close();
});
