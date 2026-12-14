import { expect, type APIRequestContext, test } from "@playwright/test";
import { e2eEmail, signIn } from "./helpers";

const ORIGIN = { origin: "http://localhost:5173" };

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

  test("every screen except Quick Send leads to /signin", async ({ page }) => {
    for (const path of ["/", "/tasks", "/prompts", "/team", "/admin"]) {
      await page.goto(path);
      await expect(page, path).toHaveURL(/\/signin$/);
    }
    await page.goto("/send");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Quick Send");
    await expect(page).toHaveURL(/\/send$/);
  });

  test("an address that isn't on a team gets one plain message, with the form still there", async ({
    page,
  }) => {
    await page.goto("/signin");
    await page.getByLabel("Email").fill("nobody@example.com");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("alert")).toHaveText(
      "That address isn't on a team. Ask your admin to add the email you use with Google.",
    );
    await expect(page.getByLabel("Email")).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: "tmp/signin-390-light.png" });
  });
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

  await page.reload();
  await expect(page).toHaveURL(/\/signin$/);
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
  const page = await context.newPage();
  await signIn(page, member.email);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Due soon");

  await request.post(`/api/members/${member.id}/revoke`, { headers: ORIGIN, data: {} });

  // No reload: the tab just moves to a screen that needs data.
  await page.getByRole("navigation").getByRole("link", { name: "Team" }).click();
  await expect(page).toHaveURL(/\/signin$/);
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
