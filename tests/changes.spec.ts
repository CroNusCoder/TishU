import { expect, type Response, test } from "@playwright/test";
import { blockLiveSocket, e2eEmail, signIn } from "./helpers";

const ORIGIN = { origin: "http://localhost:5173" };

// Step 3.08: these are the fallback when the live socket can't open (live.spec.ts has the socket itself).

test("without the live socket, a change in one browser shows in another within 30 seconds, and nothing refetches until then", async ({
  browser,
  request,
}) => {
  test.setTimeout(120_000);

  const options = await request.get("/api/members/options");
  const { projects } = (await options.json()) as { projects: { id: string; name: string }[] };
  const projectId = projects.find((p) => p.name === "Coding Lab")?.id;

  const created = await request.post("/api/members", {
    headers: ORIGIN,
    data: {
      email: e2eEmail(),
      name: `Watcher ${Date.now()}`,
      role: "member",
      projectIds: [projectId],
    },
  });
  const { member } = (await created.json()) as { member: { id: string; email: string } };
  const { email } = member;

  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport: { width: 390, height: 844 },
  });
  await blockLiveSocket(context);
  const page = await context.newPage();
  await signIn(page, email);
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

  // The next poll, at most 30 seconds away, sees the change; the screen then refetches and shows it. Timing the poll
  // rather than the render keeps a slow CI render from failing a 30-second rule the app meets.
  const startedAt = Date.now();
  let changed = false;
  while (!changed && Date.now() - startedAt < 31_000) {
    changed = (await (await nextPoll()).json()).changed === true;
  }
  expect(changed).toBe(true);
  expect(Date.now() - startedAt).toBeLessThan(31_000);
  await expect(page.getByRole("link", { name: title })).toBeVisible({ timeout: 5_000 });
  expect(homeLoads).toBeGreaterThan(0);

  await context.close();
});

test("without the live socket, coming back to the tab asks at once, and refetches only when something changed", async ({
  page,
  request,
}) => {
  await blockLiveSocket(page);
  // The first poll, which only sets the time to ask from. Listen before the page loads, or a quick poll is missed.
  const firstPoll = page.waitForResponse((r) => r.url().includes("/api/changes"));
  await page.goto("/");
  await page.getByRole("heading", { name: "Due soon" }).waitFor();
  await firstPoll;

  let homeLoads = 0;
  page.on("request", (r) => {
    if (r.url().endsWith("/api/home")) homeLoads += 1;
  });
  const polls: Response[] = [];
  page.on("response", (r) => {
    if (r.url().includes("/api/changes")) polls.push(r);
  });
  const backToTab = async () => {
    // What the browser sends when the tab is shown again; TanStack Query listens on window. A focus that lands while
    // the previous poll is still being handled joins that poll instead of asking again, so send it again until a
    // fresh poll goes out. Every poll that answers counts, so a second one can't hide the first.
    const before = polls.length;
    for (let attempt = 0; attempt < 20 && polls.length === before; attempt += 1) {
      await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
      await page.waitForTimeout(250);
    }
    const answers = (await Promise.all(polls.slice(before).map((r) => r.json()))) as {
      changed: boolean;
    }[];
    expect(answers.length).toBeGreaterThan(0);
    return { changed: answers.some((a) => a.changed) };
  };

  // Nothing changed: one cheap poll, and the screen isn't loaded again.
  expect((await backToTab()).changed).toBe(false);
  expect(homeLoads).toBe(0);

  // A change made elsewhere shows as soon as they come back, well before the next 30-second poll.
  const options = await request.get("/api/members/options");
  const { projects } = (await options.json()) as { projects: { id: string; name: string }[] };
  const made = await request.post("/api/tasks", {
    headers: ORIGIN,
    data: {
      projectId: projects.find((p) => p.name === "Coding Lab")?.id,
      title: `Focus ${Date.now()}`,
    },
  });
  expect(made.status()).toBe(201);
  expect((await backToTab()).changed).toBe(true);
  await expect.poll(() => homeLoads, { timeout: 5_000 }).toBeGreaterThan(0);
});
