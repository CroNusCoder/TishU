import { expect, test } from "@playwright/test";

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
