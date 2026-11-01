import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 } });

test("use a seeded template, then make and edit one of your own", async ({ page }) => {
  await page.goto("/tasks/new");
  await page.getByRole("link", { name: "Templates" }).click();
  await expect(page.getByRole("heading", { name: "Templates" })).toBeVisible();

  // The three from the design, described as the design does.
  await expect(page.getByRole("button", { name: /New lab content pack/ })).toContainText(
    "5 tasks · 1 week",
  );
  await expect(page.getByRole("button", { name: /Contest prep/ })).toContainText(
    "4 tasks · 5 days",
  );
  const weekly = page.getByRole("button", { name: /Weekly intern report/ });
  await expect(weekly).toContainText("every Friday");

  await weekly.click();
  await expect(page.getByText(/Repeats every Friday at 6 PM/)).toBeVisible();

  const pack = page.getByRole("button", { name: /New lab content pack/ });
  await pack.click();
  await expect(page.getByTestId("template-step")).toHaveCount(5);
  await expect(page.getByTestId("template-step").first()).toContainText("Day 1");
  await page.getByLabel("For").selectOption({ label: "Electronics Lab" });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "tmp/templates-390-light.png" });

  await page.getByRole("button", { name: "Create 5 tasks" }).click();
  // Those assigned to someone not on Electronics Lab are left for you to give out.
  await expect(page.getByRole("status")).toContainText("Created 5 tasks.");
  await expect(page.getByRole("status")).toContainText("nobody yet");
  await page.getByRole("link", { name: "See tasks" }).click();
  await expect(page.getByRole("link", { name: "Outline the lab’s topics" }).first()).toBeVisible();

  // Now a new one.
  const name = `Onboarding ${Date.now()}`;
  await page.goto("/templates");
  await page.getByRole("link", { name: "New", exact: true }).click();
  await page.getByLabel("Template name").fill(name);
  await page.getByLabel("Step 1 task").fill("Say hello");
  await page.getByRole("button", { name: "+ Add a step" }).click();
  await page.getByLabel("Step 2 day").fill("3");
  await page.getByLabel("Step 2 task").fill("Check in");
  await page.getByRole("button", { name: "Add template" }).click();

  const mine = page.getByRole("button", { name: new RegExp(name) });
  await expect(mine).toContainText("2 tasks · 3 days");
  await mine.click();
  await expect(page.getByTestId("template-step").nth(1)).toContainText("Day 3");

  await page.getByRole("link", { name: "Edit this template" }).click();
  await expect(page.getByLabel("Step 2 task")).toHaveValue("Check in");
  await page.getByLabel("Repeat every week").check();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("button", { name: new RegExp(name) })).toContainText("every Friday");

  page.on("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: new RegExp(name) }).click();
  await page.getByRole("button", { name: "Archive" }).click();
  await expect(page.getByRole("button", { name: new RegExp(name) })).toHaveCount(0);
});

test("an intern without the setting can look but not create", async ({ browser, request }) => {
  const created = await request.post("/api/members", {
    headers: { origin: "http://localhost:5173" },
    data: { name: `Looker ${Date.now()}`, role: "intern" },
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

  await page.goto("/tasks/new");
  await expect(page.getByRole("link", { name: "Templates" })).toHaveCount(0);
  await page.goto("/templates");
  await expect(page.getByRole("button", { name: /New lab content pack/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Create/ })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "New", exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Edit this template" })).toHaveCount(0);
  await context.close();
});
