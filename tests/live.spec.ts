import { expect, test } from "@playwright/test";
import { e2eEmail, signIn } from "./helpers";

const ORIGIN = { origin: "http://localhost:5173" };
// LIVE_SIGNED_OUT in packages/shared/src/live.ts.
const LIVE_SIGNED_OUT = "signed-out";

/**
 * Step 3.08: with the live socket up, a change made in one browser shows in another in a few seconds, far sooner than
 * the 30-second poll, and the socket carries only `{ kind, id }`.
 */
test("a change in one browser shows in another at once over the live socket", async ({
  browser,
  request,
}) => {
  test.setTimeout(90_000);

  const options = await request.get("/api/members/options");
  const { projects } = (await options.json()) as { projects: { id: string; name: string }[] };
  const projectId = projects.find((p) => p.name === "Coding Lab")?.id;
  const created = await request.post("/api/members", {
    headers: ORIGIN,
    data: {
      email: e2eEmail(),
      name: `Live ${Date.now()}`,
      role: "member",
      projectIds: [projectId],
    },
  });
  const { member } = (await created.json()) as { member: { id: string; email: string } };

  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  const frames: string[] = [];
  const opened = page.waitForEvent("websocket", (ws) => ws.url().endsWith("/api/live"));
  page.on("websocket", (ws) => {
    if (!ws.url().endsWith("/api/live")) return;
    ws.on("framereceived", (frame) => frames.push(String(frame.payload)));
  });
  await signIn(page, member.email);
  await page.getByRole("heading", { name: "Due soon" }).waitFor();
  await opened;
  // When the socket comes up the page asks once for anything missed; after that the poll only runs every 5 minutes.
  await page.waitForResponse((r) => r.url().includes("/api/changes"));

  const title = `Live socket ${Date.now()}`;
  const startedAt = Date.now();
  const made = await request.post("/api/tasks", {
    headers: ORIGIN,
    data: { projectId, title, assigneeId: member.id, dueAt: Date.now() + 86_400_000 },
  });
  expect(made.status()).toBe(201);

  await expect(page.getByRole("link", { name: title })).toBeVisible({ timeout: 10_000 });
  expect(Date.now() - startedAt).toBeLessThan(15_000);

  // Only what kind of thing changed and its id; never the title.
  const events = frames.filter((f) => f !== "pong");
  expect(events.length).toBeGreaterThan(0);
  for (const event of events) {
    expect(event).not.toContain(title);
    expect(Object.keys(JSON.parse(event) as object).sort()).toEqual(["id", "kind"]);
  }

  await context.close();
});

test("a revoked member is told on the socket and sent to sign-in", async ({ browser, request }) => {
  test.setTimeout(90_000);
  const options = await request.get("/api/members/options");
  const { projects } = (await options.json()) as { projects: { id: string; name: string }[] };
  const projectId = projects.find((p) => p.name === "Coding Lab")?.id;
  const created = await request.post("/api/members", {
    headers: ORIGIN,
    data: {
      email: e2eEmail(),
      name: `Leaving ${Date.now()}`,
      role: "member",
      projectIds: [projectId],
    },
  });
  const { member } = (await created.json()) as { member: { id: string; email: string } };

  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
  });
  const page = await context.newPage();
  const opened = page.waitForEvent("websocket", (ws) => ws.url().endsWith("/api/live"));
  await signIn(page, member.email);
  const socket = await opened;
  await page.waitForResponse((r) => r.url().includes("/api/changes"));
  // The room says "signed-out" and closes its end. Through the local dev server the close frame itself doesn't reach
  // the browser, so the test waits for the message; the worker's tests check the close code.
  const told = socket.waitForEvent("framereceived", {
    predicate: (frame) => frame.payload === LIVE_SIGNED_OUT,
    timeout: 15_000,
  });

  const revoked = await request.post(`/api/members/${member.id}/revoke`, {
    headers: ORIGIN,
    data: {},
  });
  expect(revoked.status()).toBe(200);
  await told;
  // The page asks again, is told the session is gone, and goes to sign-in.
  await page.waitForURL((url) => url.pathname === "/signin", { timeout: 15_000 });
  await context.close();
});
