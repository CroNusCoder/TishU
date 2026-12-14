import { expect, test } from "@playwright/test";
import { e2eEmail, signIn } from "./helpers";

const ORIGIN = { origin: "http://localhost:5173" };

test.use({ viewport: { width: 1280, height: 860 } });

test("an admin adds, renames, moves and archives projects", async ({ page }) => {
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto("/admin");
  await page.getByRole("link", { name: "Projects" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Projects");

  const rows = page.getByTestId("project-row");
  await expect(rows.filter({ has: page.getByLabel("Name of KovaanOS") })).toHaveCount(1);
  await expect(page.getByLabel("Name of Coding Lab")).toBeVisible();

  const name = `Robotics ${Date.now()}`;
  await page.getByLabel("New project", { exact: true }).fill(name);
  await page.getByLabel("New project under").selectOption({ label: "  › Labs" });
  await page.getByLabel("New project status").selectOption("building");
  await page.getByRole("button", { name: "Add project" }).click();
  const input = page.getByLabel(`Name of ${name}`);
  await expect(input).toBeVisible();
  await expect(page.getByLabel(`Status of ${name}`)).toHaveValue("building");

  const renamed = `${name} Lab`;
  await input.fill(renamed);
  await input.blur();
  await expect(page.getByLabel(`Name of ${renamed}`)).toBeVisible();

  // It can't be moved under itself, but it can go to the top level.
  const move = page.getByLabel(`Move ${renamed} under`);
  await expect(move.getByRole("option", { name: renamed })).toHaveCount(0);
  await move.selectOption({ label: "Top level" });
  await expect(page.getByLabel(`Move ${renamed} under`)).toHaveValue("");

  await page.screenshot({ path: "tmp/projects-1280.png", fullPage: true });

  const row = rows.filter({ has: page.getByLabel(`Name of ${renamed}`) });
  await row.getByRole("button", { name: "Archive" }).click();
  await expect(page.getByLabel(`Name of ${renamed}`)).toHaveCount(0);
});

test("the Add member panel offers a new project straight away", async ({ page }) => {
  const name = `Chip ${Date.now()}`;
  await page.goto("/admin/projects");
  await page.getByLabel("New project", { exact: true }).fill(name);
  await page.getByRole("button", { name: "Add project" }).click();
  await expect(page.getByLabel(`Name of ${name}`)).toBeVisible();
  await page.getByRole("complementary").getByRole("link", { name: "Members" }).click();
  await expect(page.getByRole("button", { name })).toBeVisible();
});

test("a signed-out visitor can't reach the screen", async ({ browser }) => {
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
  });
  const page = await context.newPage();
  await page.goto("/admin/projects");
  await expect(page).toHaveURL(/\/signin(\?.*)?$/);
  await context.close();
});

test("an admin puts someone in charge of a project", async ({ page }) => {
  const name = `Owned ${Date.now()}`;
  await page.goto("/admin/projects");
  // Typed only once the list has loaded, so the form can't be reset under the typing.
  await expect(page.getByTestId("project-row").first()).toBeVisible();
  const field = page.getByLabel("New project", { exact: true });
  await field.fill(name);
  await expect(field).toHaveValue(name);
  await page.getByRole("button", { name: "Add project" }).click();
  const owner = page.getByLabel(`Who is in charge of ${name}`);
  await expect(owner).toHaveValue("", { timeout: 10_000 });
  const someone = await owner.locator("option").nth(1).getAttribute("value");
  if (!someone) throw new Error("No one to put in charge");
  await owner.selectOption(someone);
  await page.reload();
  await expect(page.getByLabel(`Who is in charge of ${name}`)).toHaveValue(someone);
});

test("a lead changes only the branch they are in charge of", async ({ browser, request }) => {
  const stamp = Date.now();
  const created = await request.post("/api/members", {
    headers: ORIGIN,
    data: { name: `Lead ${stamp}`, email: e2eEmail(), role: "lead" },
  });
  const lead = ((await created.json()) as { member: { id: string; email: string } }).member;
  const branch = `Branch ${stamp}`;
  const made = await request.post("/api/projects", {
    headers: ORIGIN,
    data: { name: branch, ownerMemberId: lead.id },
  });
  const { id: branchId } = (await made.json()) as { id: string };
  await request.post("/api/projects", {
    headers: ORIGIN,
    data: { name: `Inside ${stamp}`, parentId: branchId },
  });

  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport: { width: 1280, height: 860 },
  });
  const page = await context.newPage();
  await signIn(page, lead.email);
  // A first sign-in passes the welcome screen to Home; later ones open on the map (step 1.15).
  await page.getByRole("heading", { level: 1 }).waitFor();
  await page.goto("/team");
  await page.locator("#main").getByRole("link", { name: "Projects", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Projects");

  // Their own branch can be changed; everything else is only shown.
  await expect(page.getByLabel(`Name of ${branch}`)).toBeVisible();
  await expect(page.getByLabel(`Name of Inside ${stamp}`)).toBeVisible();
  await expect(
    page.getByTestId("project-row").filter({ hasText: "KovaanOS" }).first(),
  ).toBeVisible();
  await expect(page.getByLabel("Name of KovaanOS")).toHaveCount(0);

  // A new project goes under their branch; the top level isn't offered.
  const under = page.getByLabel("New project under");
  await expect(under.getByRole("option", { name: "Top level" })).toHaveCount(0);
  await expect(under.getByRole("option", { name: "KovaanOS" })).toHaveCount(0);
  await page.getByLabel("New project", { exact: true }).fill(`Added ${stamp}`);
  await under.selectOption({ label: branch });
  await page.getByRole("button", { name: "Add project" }).click();
  await expect(page.getByLabel(`Name of Added ${stamp}`)).toBeVisible();
  await expect(page.getByLabel(`Move Added ${stamp} under`)).toHaveValue(branchId);
  await page.screenshot({ path: "tmp/projects-lead-1280.png", fullPage: true });
  await context.close();
});

test("a member without a branch is sent home from the screen", async ({ browser, request }) => {
  const created = await request.post("/api/members", {
    headers: ORIGIN,
    data: { name: `Member ${Date.now()}`, email: e2eEmail(), role: "member" },
  });
  const { email } = ((await created.json()) as { member: { email: string } }).member;
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
  });
  const page = await context.newPage();
  await signIn(page, email);
  await page.getByRole("heading", { name: "Due soon" }).waitFor();
  await page.goto("/admin/projects");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Due soon");
  await context.close();
});
