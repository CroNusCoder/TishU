import { expect, type APIRequestContext, test } from "@playwright/test";
import { blockLiveSocket, chooseGoogleAccount, e2eEmail, signIn } from "./helpers";

const ORIGIN = { origin: "http://localhost:5173" };
const LANDING_HEADING = "Know what your team is doing, in one screen.";

/** Adds someone as the seeded owner and returns the email they sign in with. */
async function newMember(request: APIRequestContext, name: string) {
  const res = await request.post("/api/members", {
    headers: ORIGIN,
    data: { name, email: e2eEmail(), role: "member", endsOn: "2099-01-31" },
  });
  expect(res.status()).toBe(201);
  return ((await res.json()) as { member: { id: string; email: string } }).member;
}

test.describe("signed out", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("every screen except Quick Send and the public page leads to /signin", async ({ page }) => {
    for (const path of ["/tasks", "/prompts", "/team", "/admin"]) {
      await page.goto(path);
      await expect(page, path).toHaveURL(/\/signin(\?.*)?$/);
    }
    await page.goto("/send");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Quick Send");
    await expect(page).toHaveURL(/\/send$/);
  });

  test("a Google account that isn't on a team is told so, by name, and can try another", async ({
    page,
  }) => {
    await page.goto("/signin");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Join your team");
    await chooseGoogleAccount(page, "nobody@example.com");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Not on a team yet");
    await expect(page.getByText("nobody@example.com")).toBeVisible();
    await expect(page.getByRole("link", { name: "Use a different account" })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: "tmp/signin-390-light.png" });
  });

  test("an unverified Google address gets no session", async ({ page }) => {
    await page.goto("/signin");
    await chooseGoogleAccount(page, "owner@example.com", { unverified: true });
    await expect(page.getByRole("alert")).toHaveText("Google sign-in didn't work. Try again.");
    await page.goto("/tasks");
    await expect(page).toHaveURL(/\/signin(\?.*)?$/);
  });

  test("a deep link comes back to the same screen after signing in", async ({ page }) => {
    await page.goto("/prompts");
    await expect(page).toHaveURL(/\/signin\?returnTo=/);
    await chooseGoogleAccount(page, "owner@example.com");
    await expect(page).toHaveURL(/localhost:5173\/prompts$/);
  });
});

test("a first sign-in shows the welcome screen, then sign out works", async ({
  browser,
  request,
}) => {
  const { email } = await newMember(request, `Welcome Person ${Date.now()}`);
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  await page.goto("/signin");
  await chooseGoogleAccount(page, email, { name: "Welcome Person" });
  await expect(page).toHaveURL(/\/welcome$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/^You’re in, Welcome/);
  await expect(page.getByText("You can see")).toBeVisible();
  await page.screenshot({ path: "tmp/welcome-390-light.png" });
  await page.getByRole("link", { name: "See my tasks" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Due soon");

  // A second sign-in on the same account goes straight in.
  await page.goto("/team");
  await page.getByRole("button", { name: "Sign out this device" }).click();
  await expect(page).toHaveURL(/\/signin(\?.*)?$/);
  await chooseGoogleAccount(page, email);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Due soon");
  await context.close();
});

test("a person signs in in a private window, any case, and stays signed in", async ({
  browser,
  request,
}) => {
  const { email } = await newMember(request, `Meghana Reddy ${Date.now()}`);

  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  await signIn(page, email.toUpperCase());
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Due soon");

  const [cookie] = (await context.cookies()).filter((c) => c.name === "tishu_session");
  expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: "Lax", path: "/" });
  // Page scripts can't see it.
  expect(await page.evaluate(() => document.cookie)).not.toContain("tishu_session");

  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Due soon");
  await context.close();
});

test("revoking someone signs them out on their next request", async ({ browser, request }) => {
  const created = await request.post("/api/members", {
    headers: ORIGIN,
    data: { name: `Revoke Me ${Date.now()}`, email: e2eEmail(), role: "member" },
  });
  const { member } = (await created.json()) as { member: { id: string; email: string } };

  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
  });
  const page = await context.newPage();
  await signIn(page, member.email);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Due soon");

  const revoked = await request.post(`/api/members/${member.id}/revoke`, {
    headers: ORIGIN,
    data: {},
  });
  expect(revoked.status()).toBe(200);

  // Home becomes the public page for someone signed out (step 1.18); every other screen goes to sign-in.
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(LANDING_HEADING);
  await expect(page.getByRole("navigation")).toHaveCount(0);
  await page.goto("/tasks");
  await expect(page).toHaveURL(/\/signin(\?.*)?$/);
  await context.close();
});

test("a revoked person is sent to /signin as soon as the app next asks the server", async ({
  browser,
  request,
}) => {
  const created = await request.post("/api/members", {
    headers: ORIGIN,
    data: { name: `No Reload ${Date.now()}`, email: e2eEmail(), role: "member" },
  });
  const { member } = (await created.json()) as { member: { id: string; email: string } };
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport: { width: 390, height: 844 },
  });
  // Without the live socket, which would tell the tab at once (step 3.08), this checks the next request alone.
  await blockLiveSocket(context);
  const page = await context.newPage();
  await signIn(page, member.email);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Due soon");

  await request.post(`/api/members/${member.id}/revoke`, { headers: ORIGIN, data: {} });

  // No reload: the tab just moves to a screen that needs data. A refetch on the screen may find the session gone first
  // and send them on already, so the click is only a nudge; the URL is the check.
  await page
    .getByRole("navigation")
    .getByRole("link", { name: "Team" })
    .click({ timeout: 5_000 })
    .catch(() => undefined);
  await expect(page).toHaveURL(/\/signin(\?.*)?$/, { timeout: 15_000 });
  await context.close();
});

test.describe("the built app on the Worker", () => {
  test.use({ baseURL: "http://localhost:8787", storageState: { cookies: [], origins: [] } });

  test("signing in works under the CSP, with the real Origin check", async ({ browser, page }) => {
    const admin = await browser.newContext({
      baseURL: "http://localhost:8787",
      storageState: "tmp/e2e-admin.json",
    });
    const email = await admin.request
      .post("/api/members", {
        headers: { origin: "http://localhost:8787" },
        data: { name: `Built App ${Date.now()}`, email: e2eEmail(), role: "member" },
      })
      .then(async (res) => ((await res.json()) as { member: { email: string } }).member.email);
    await admin.close();

    const violations: string[] = [];
    page.on("console", (message) => {
      if (/content security policy/i.test(message.text())) violations.push(message.text());
    });
    await signIn(page, email);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Due soon");
    expect(violations).toEqual([]);
  });

  test("the task and prompt screens work under the CSP", async ({ browser }) => {
    const admin = await browser.newContext({
      baseURL: "http://localhost:8787",
      storageState: "tmp/e2e-admin.json",
    });
    const headers = { origin: "http://localhost:8787" };
    const options = (await (await admin.request.get("/api/members/options")).json()) as {
      projects: { id: string; name: string }[];
    };
    const created = await admin.request.post("/api/tasks", {
      headers,
      data: {
        projectId: options.projects[0]?.id,
        title: `Under the CSP ${Date.now()}`,
        checklist: ["One", "Two"],
      },
    });
    const { id } = (await created.json()) as { id: string };
    const state = await admin.storageState();
    await admin.close();

    const context = await browser.newContext({
      baseURL: "http://localhost:8787",
      storageState: state,
    });
    const signedIn = await context.newPage();
    const violations: string[] = [];
    signedIn.on("console", (message) => {
      if (/content security policy/i.test(message.text())) violations.push(message.text());
    });

    // The progress bar's width is the one inline style here, and it must still apply.
    await signedIn.goto(`/tasks/${id}`);
    await signedIn.getByRole("checkbox", { name: "One" }).click();
    await expect(signedIn.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "50");
    const bar = signedIn.getByRole("progressbar").locator("div");
    await expect.poll(async () => (await bar.boundingBox())?.width ?? 0).toBeGreaterThan(0);

    for (const path of ["/", "/tasks", "/tasks/new", "/prompts"]) {
      await signedIn.goto(path);
      await signedIn.getByRole("heading", { level: 1 }).waitFor();
    }
    expect(violations).toEqual([]);
    await context.close();
  });
});
