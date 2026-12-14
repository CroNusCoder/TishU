import { expect, type APIRequestContext, type Browser, test } from "@playwright/test";

const ORIGIN = { origin: "http://localhost:5173" };

async function joinNewMember(
  browser: Browser,
  request: APIRequestContext,
  role: "intern" | "member",
) {
  const created = await request.post("/api/members", {
    headers: ORIGIN,
    data: { name: `${role} ${Date.now()}`, role },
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
  return { context, page };
}

test("pair a second browser with a code, then sign out of both", async ({ browser, request }) => {
  const first = await joinNewMember(browser, request, "intern");
  first.page.on("dialog", (dialog) => void dialog.accept());

  await first.page.goto("/team");
  await first.page.getByRole("button", { name: "Add a device" }).click();
  const code = await first.page.getByTestId("pairing-code").textContent();
  expect(code).toMatch(/^\d{6}$/);
  await expect(first.page.getByAltText(/QR code/)).toBeVisible();
  await expect(first.page.getByText(/Expires in 4:5\d|Expires in 5:00/)).toBeVisible();
  await first.page.screenshot({ path: "tmp/team-390-pairing.png" });

  const secondContext = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
  });
  const second = await secondContext.newPage();
  await second.goto("/pair");
  await second.getByLabel("Pairing code").fill(code ?? "");
  await second.getByRole("button", { name: "Add this device" }).click();
  await expect(second.getByRole("heading", { name: "Due soon" })).toBeVisible();

  // The code only works once.
  const thirdContext = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
  });
  const third = await thirdContext.newPage();
  await third.goto(`/pair#${code}`);
  await expect(third.getByLabel("Pairing code")).toHaveValue(code ?? "");
  await third.getByRole("button", { name: "Add this device" }).click();
  await expect(third.getByRole("alert")).toContainText("That code didn't work");

  await first.page.getByRole("button", { name: "Done" }).click();
  await first.page.getByRole("button", { name: "Sign out all my devices" }).click();
  await expect(first.page).toHaveURL(/\/join$/);
  await second.reload();
  await expect(second).toHaveURL(/\/join$/);

  await first.context.close();
  await secondContext.close();
  await thirdContext.close();
});

test("an intern sees the team but no admin controls", async ({ browser, request }) => {
  const intern = await joinNewMember(browser, request, "intern");
  await intern.page.goto("/team");
  await expect(intern.page.getByTestId("team-member").first()).toBeVisible();
  await expect(intern.page.getByRole("button", { name: "Revoke" })).toHaveCount(0);
  await expect(intern.page.getByText("KOVAAN-4821")).toHaveCount(0);
  await expect(intern.page.getByText("Interns can")).toHaveCount(0);
  await expect(intern.page.getByRole("link", { name: /Add member/ })).toHaveCount(0);
  await expect(intern.page.getByRole("button", { name: "Add a device" })).toBeVisible();
  await expect(intern.page.getByRole("heading", { name: "Admin" })).toHaveCount(0);

  await intern.page.setViewportSize({ width: 1280, height: 800 });
  await expect(intern.page.getByRole("link", { name: "Check-ins" })).toBeVisible();
  await expect(intern.page.getByRole("navigation", { name: "Admin" })).toHaveCount(0);
  await intern.page.setViewportSize({ width: 390, height: 844 });

  await intern.page.goto("/admin");
  await expect(intern.page.getByRole("heading", { name: "Due soon" })).toBeVisible();
  await intern.context.close();
});

test("an admin changes the intern settings, and they stick", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/team");
  await expect(page.getByText("KOVAAN-4821")).toBeVisible();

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
  await expect(settings.getByRole("heading", { name: "Interns can" })).toBeVisible();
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
    "Admin",
    "Interns can",
    "Notifications",
    "Your devices",
    "Appearance",
  ]);
});

test("an admin revokes someone from the Team screen", async ({ browser, page, request }) => {
  page.on("dialog", (dialog) => void dialog.accept());
  const member = await joinNewMember(browser, request, "member");

  await page.goto("/team");
  const row = page.getByTestId("team-member").filter({ hasText: "Member" }).last();
  await row.getByRole("button", { name: "Revoke" }).click();
  await expect(row).toHaveCount(1);

  await member.page.reload();
  await expect(member.page).toHaveURL(/\/join$/);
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
  await expect(page.getByRole("heading", { name: "Members" })).toBeVisible();
});
