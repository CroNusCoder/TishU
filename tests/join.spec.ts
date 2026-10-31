import { expect, type APIRequestContext, test } from "@playwright/test";

const ORIGIN = { origin: "http://localhost:5173" };

/** Asks the API, as the admin, for a new member's code. */
async function newMemberCode(request: APIRequestContext, name: string) {
  const res = await request.post("/api/members", {
    headers: ORIGIN,
    data: { name, role: "intern", endsOn: "2099-01-31" },
  });
  expect(res.status()).toBe(201);
  return ((await res.json()) as { code: string }).code;
}

test.describe("signed out", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("every screen except Quick Send leads to /join", async ({ page }) => {
    for (const path of ["/", "/tasks", "/prompts", "/team", "/admin"]) {
      await page.goto(path);
      await expect(page, path).toHaveURL(/\/join$/);
    }
    await page.goto("/send");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Quick Send");
    await expect(page).toHaveURL(/\/send$/);
  });

  test("wrong codes get one plain message, with the form still there", async ({ page }) => {
    await page.goto("/join");
    await page.getByLabel("Team code").fill("KOVAAN-4821");
    await page.getByLabel("Your member code").fill("2222-2222");
    await page.getByRole("button", { name: "Join team" }).click();
    await expect(page.getByRole("alert")).toHaveText(
      "Those codes didn't work. Check both, or ask your admin for a new one.",
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: "tmp/join-390-light.png" });
  });
});

test("a person joins in a private window, and the same code fails the second time", async ({
  browser,
  request,
}) => {
  const code = await newMemberCode(request, `Meghana Reddy ${Date.now()}`);

  const first = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport: { width: 390, height: 844 },
  });
  const page = await first.newPage();
  await page.goto("/join");
  await page.getByLabel("Team code").fill("kovaan-4821");
  await page.getByLabel("Your member code").fill(code.toLowerCase());
  await page.getByRole("button", { name: "Join team" }).click();

  await expect(page.getByRole("heading", { level: 1 })).toHaveText("You’re in, Meghana");
  await expect(page.getByText("Kovaan team · Intern until 31 Jan 2099")).toBeVisible();
  await page.screenshot({ path: "tmp/welcome-390-light.png" });

  const [cookie] = (await first.cookies()).filter((c) => c.name === "tishu_session");
  expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: "Lax", path: "/" });
  // Page scripts can't see it.
  expect(await page.evaluate(() => document.cookie)).not.toContain("tishu_session");

  await page.getByRole("link", { name: "See my tasks" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Due soon");
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Due soon");

  const second = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
  });
  const again = await second.newPage();
  await again.goto("/join");
  await again.getByLabel("Team code").fill("KOVAAN-4821");
  await again.getByLabel("Your member code").fill(code);
  await again.getByRole("button", { name: "Join team" }).click();
  await expect(again.getByRole("alert")).toContainText("Those codes didn't work");

  await first.close();
  await second.close();
});

test("revoking someone signs them out on their next request", async ({ browser, request }) => {
  const created = await request.post("/api/members", {
    headers: ORIGIN,
    data: { name: `Revoke Me ${Date.now()}`, role: "intern" },
  });
  const { code, member } = (await created.json()) as { code: string; member: { id: string } };

  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
  });
  const page = await context.newPage();
  await page.goto("/join");
  await page.getByLabel("Team code").fill("KOVAAN-4821");
  await page.getByLabel("Your member code").fill(code);
  await page.getByRole("button", { name: "Join team" }).click();
  await page.getByRole("link", { name: "See my tasks" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Due soon");

  const revoked = await request.post(`/api/members/${member.id}/revoke`, {
    headers: ORIGIN,
    data: {},
  });
  expect(revoked.status()).toBe(200);

  await page.reload();
  await expect(page).toHaveURL(/\/join$/);
  await context.close();
});

test("a revoked person is sent to /join as soon as the app next asks the server", async ({
  browser,
  request,
}) => {
  const created = await request.post("/api/members", {
    headers: ORIGIN,
    data: { name: `No Reload ${Date.now()}`, role: "intern" },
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
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Due soon");

  await request.post(`/api/members/${member.id}/revoke`, { headers: ORIGIN, data: {} });

  // No reload: the tab just moves to a screen that needs data.
  await page.getByRole("navigation").getByRole("link", { name: "Team" }).click();
  await expect(page).toHaveURL(/\/join$/);
  await context.close();
});

test.describe("the built app on the Worker", () => {
  test.use({ baseURL: "http://localhost:8787", storageState: { cookies: [], origins: [] } });

  test("joining works under the CSP, with the real Origin check", async ({ browser, page }) => {
    const admin = await browser.newContext({
      baseURL: "http://localhost:8787",
      storageState: "tmp/e2e-admin.json",
    });
    const code = await admin.request
      .post("/api/members", {
        headers: { origin: "http://localhost:8787" },
        data: { name: `Built App ${Date.now()}`, role: "intern" },
      })
      .then(async (res) => ((await res.json()) as { code: string }).code);
    await admin.close();

    const violations: string[] = [];
    page.on("console", (message) => {
      if (/content security policy/i.test(message.text())) violations.push(message.text());
    });
    await page.goto("/join");
    await page.getByLabel("Team code").fill("KOVAAN-4821");
    await page.getByLabel("Your member code").fill(code);
    await page.getByRole("button", { name: "Join team" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("You’re in, Built");
    await page.getByRole("link", { name: "See my tasks" }).click();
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
