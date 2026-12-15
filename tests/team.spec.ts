import { expect, type APIRequestContext, type Browser, test } from "@playwright/test";
import { e2eEmail, signIn } from "./helpers";

const ORIGIN = { origin: "http://localhost:5173" };

async function joinNewMember(
  browser: Browser,
  request: APIRequestContext,
  role: "member" | "lead",
) {
  const name = `${role} ${Date.now()}`;
  const created = await request.post("/api/members", {
    headers: ORIGIN,
    data: { name, email: e2eEmail(), role },
  });
  const { email } = ((await created.json()) as { member: { email: string } }).member;
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  await signIn(page, email);
  // A first sign-in goes through the welcome screen, whose button opens My day for every role (step 1.15).
  await page.getByRole("heading", { name: "Due soon" }).waitFor();
  return { name, email, context, page };
}

test("sign in on a second browser, sign it out from the first, then everywhere else", async ({
  browser,
  request,
}) => {
  const first = await joinNewMember(browser, request, "member");
  first.page.on("dialog", (dialog) => void dialog.accept());

  const open = async () => {
    const context = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      baseURL: "http://localhost:5173",
    });
    const page = await context.newPage();
    return { context, page };
  };
  const second = await open();
  const third = await open();

  for (const other of [second, third]) {
    await signIn(other.page, first.email);
    await other.page.getByRole("heading", { name: "Due soon" }).waitFor();
  }

  await first.page.goto("/team");
  const devices = first.page.getByTestId("device");
  await expect(devices).toHaveCount(3);
  await expect(devices.first()).toContainText("This device");
  await first.page.screenshot({ path: "tmp/team-390-devices.png" });

  // Sign out one other device: that one goes back to sign-in, the other stays in.
  await devices
    .nth(1)
    .getByRole("button", { name: /^Sign out/ })
    .click();
  await expect(devices).toHaveCount(2);
  const signedOut = async () => {
    let count = 0;
    for (const other of [second, third]) {
      // Signed out, Home is the public page (step 1.18).
      await other.page.goto("/");
      const home = other.page.getByRole("heading", { name: "Due soon" });
      const landing = other.page.getByRole("link", { name: "Join the waitlist" }).first();
      await expect(home.or(landing)).toBeVisible();
      if (await landing.isVisible()) count += 1;
    }
    return count;
  };
  expect(await signedOut()).toBe(1);

  await first.page.getByRole("button", { name: "Sign out everywhere else" }).click();
  await expect(devices).toHaveCount(1);
  expect(await signedOut()).toBe(2);
  await first.page.reload();
  await expect(first.page.getByRole("heading", { name: "Team" })).toBeVisible();

  await first.context.close();
  await second.context.close();
  await third.context.close();
});

test("a member sees the team but no admin controls", async ({ browser, request }) => {
  const intern = await joinNewMember(browser, request, "member");
  await intern.page.goto("/team");
  await expect(intern.page.getByTestId("team-member").first()).toBeVisible();
  await expect(intern.page.getByRole("button", { name: "Revoke" })).toHaveCount(0);
  await expect(intern.page.getByText("Members can")).toHaveCount(0);
  await expect(intern.page.getByRole("link", { name: /Add member/ })).toHaveCount(0);
  await expect(intern.page.getByText("To add a device, sign in with Google on it.")).toBeVisible();
  await expect(intern.page.getByRole("heading", { name: "Admin" })).toHaveCount(0);

  await intern.page.setViewportSize({ width: 1280, height: 800 });
  await expect(intern.page.getByRole("link", { name: "Check-ins" })).toBeVisible();
  await expect(intern.page.getByRole("navigation", { name: "Admin" })).toHaveCount(0);
  await intern.page.setViewportSize({ width: 390, height: 844 });

  await intern.page.goto("/admin");
  await expect(intern.page.getByRole("heading", { name: "Due soon" })).toBeVisible();
  await intern.context.close();
});

test("an owner changes what members can do, and it sticks", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/team");
  await expect(page.getByRole("heading", { name: "Members can" })).toBeVisible();

  const assign = page.getByLabel("Create tasks for others");
  const prompts = page.getByLabel("Add and edit prompts");
  await expect(assign).not.toBeChecked();
  await expect(prompts).toBeChecked();
  await expect(page.getByLabel("View and copy prompts")).toBeDisabled();
  await expect(page.getByLabel("Mark their tasks done")).toBeDisabled();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "tmp/team-390-admin.png", fullPage: true });

  await assign.click();
  await expect(assign).toBeChecked();
  await expect(assign).toBeEnabled();
  await page.reload();
  await expect(assign).toBeChecked();
  await assign.click();
  await expect(assign).not.toBeChecked();
  await expect(assign).toBeEnabled();

  const guides = page.getByLabel("Write and link guides");
  await expect(guides).not.toBeChecked();
  await guides.click();
  await page.reload();
  await expect(guides).toBeChecked();
  await guides.click();
  await expect(guides).not.toBeChecked();
});

test("people and settings sit side by side on a laptop, in one column on a phone", async ({
  page,
}) => {
  const people = page.getByTestId("team-people");
  const settings = page.getByTestId("team-settings");
  const box = async (locator: typeof people) => {
    const found = await locator.boundingBox();
    if (!found) throw new Error("Not on screen");
    return found;
  };

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/team");
  await expect(people.getByRole("heading", { name: "Members" })).toBeVisible();
  await expect(people.getByRole("heading", { name: "Add someone" })).toBeVisible();
  await expect(settings.getByRole("heading", { name: "Members can" })).toBeVisible();
  await expect(settings.getByRole("heading", { name: "Notifications" })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "tmp/team-1280-admin.png", fullPage: true });

  let left = await box(people);
  let right = await box(settings);
  expect(right.x).toBeGreaterThanOrEqual(left.x + left.width);
  expect(right.y).toBe(left.y);
  // Centred in the space beside the sidebar, like the app's other screens.
  const main = await box(page.locator("#main"));
  const spaceLeft = left.x - main.x;
  const spaceRight = main.x + main.width - (right.x + right.width);
  expect(Math.abs(spaceLeft - spaceRight)).toBeLessThan(2);

  await page.setViewportSize({ width: 1024, height: 768 });
  await page.screenshot({ path: "tmp/team-1024-admin.png", fullPage: true });
  left = await box(people);
  right = await box(settings);
  expect(right.x).toBeGreaterThanOrEqual(left.x + left.width);

  await page.setViewportSize({ width: 390, height: 844 });
  left = await box(people);
  right = await box(settings);
  expect(right.x).toBe(left.x);
  expect(right.y).toBeGreaterThanOrEqual(left.y + left.height);

  // The same order on every size, so the phone and a keyboard both read it the way Team.dc.html does.
  await expect(page.getByRole("heading", { level: 2 })).toHaveText([
    "Members",
    "Add someone",
    "Your devices",
    "Admin",
    "Members can",
    "Check-ins",
    "Connected apps",
    "Notifications",
    "Appearance",
    "Skill map",
  ]);
});

test("an admin revokes someone from the Team screen", async ({ browser, page, request }) => {
  page.on("dialog", (dialog) => void dialog.accept());
  const member = await joinNewMember(browser, request, "lead");

  await page.goto("/team");
  const row = page.getByTestId("team-member").filter({ hasText: member.name });
  await row.getByRole("link", { name: "Revoke" }).click();
  await page.getByRole("button", { name: "Revoke access" }).click();
  await expect(page.getByTestId("handover-done")).toBeVisible();
  await page.goto("/team");
  // Revoked people leave the team list. Members, for owners and admins, still shows them with Restore.
  await expect(row).toHaveCount(0);

  // Their session has ended: the app no longer shows them anything, and any screen sends them to sign in.
  await member.page.reload();
  await expect(member.page.getByRole("heading", { name: "Due soon" })).toHaveCount(0);
  await member.page.goto("/tasks");
  await expect(member.page).toHaveURL(/\/signin(\?.*)?$/);
  await member.context.close();
});

test("your own row has no Revoke button, and the Add member link opens the panel", async ({
  page,
}) => {
  await page.goto("/team");
  const you = page.getByTestId("team-member").filter({ hasText: "You" });
  await expect(you.getByRole("button")).toHaveCount(0);
  await expect(you).toContainText("Owner");
  await page.getByRole("link", { name: /Add member/ }).click();
  await expect(page.getByRole("heading", { name: "Members", exact: true, level: 1 })).toBeVisible();
});
