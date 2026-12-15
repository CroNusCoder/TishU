import { expect, test } from "@playwright/test";
import { e2eEmail, signIn } from "./helpers";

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
    data: { email: e2eEmail(), name: `Looker ${Date.now()}`, role: "member" },
  });
  const { email } = ((await created.json()) as { member: { email: string } }).member;
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  await signIn(page, email);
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

test("a playbook gives someone their first week when they first sign in", async ({
  page,
  browser,
}) => {
  const name = `Playbook ${Date.now()}`;
  await page.goto("/templates");
  // The seeded one for developer interns.
  await expect(page.getByRole("button", { name: /First week: developer intern/ })).toContainText(
    "6 tasks · playbook",
  );

  await page.getByRole("link", { name: "New", exact: true }).click();
  await page.getByLabel("Template name").fill(name);
  await page.getByLabel("Step 1 task").fill("Set up your laptop");
  await page.getByLabel("Step 1 person").selectOption({ label: "The new person" });
  await page.getByRole("button", { name: "Description, checklist, guide and skills" }).click();
  await page.getByLabel("Step 1 description").fill("Get the app running locally.");
  await page.getByLabel("Step 1 checklist").fill("Install Node\nClone the repo");
  await page.getByRole("button", { name: "+ Add a step" }).click();
  await page.getByLabel("Step 2 day").fill("3");
  await page.getByLabel("Step 2 task").fill("First small fix");
  await page.getByLabel("Step 2 person").selectOption({ label: "The new person" });
  await page.getByLabel("Onboarding playbook for new people").check();
  await page.getByLabel("For people added as").selectOption("member");
  await page.getByLabel("In project").selectOption({ label: "Coding Lab" });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "tmp/playbook-form-390-light.png", fullPage: true });
  await page.getByRole("button", { name: "Add template" }).click();

  const mine = page.getByRole("button", { name: new RegExp(name) });
  await expect(mine).toContainText("2 tasks · playbook");
  await mine.click();
  await expect(page.getByTestId("step-new-person")).toHaveCount(2);
  await expect(page.getByText(/Playbook for new members, on Coding Lab/)).toBeVisible();
  await expect(page.getByTestId("template-step").first()).toContainText("2 checklist items");

  // Add someone with it.
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/admin");
  const email = e2eEmail();
  await page.getByLabel("Full name").fill(`Newbie ${Date.now()}`);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Role").selectOption("member");
  await page.getByLabel("Start with playbook (optional)").selectOption({ label: name });
  await expect(
    page.getByText(/2 tasks on Coding Lab, starting the day they first sign in/),
  ).toBeVisible();
  await page.getByRole("button", { name: "Add member", exact: true }).click();
  await expect(page.getByTestId("invite-message")).toBeVisible();

  // They sign in for the first time and find their first week waiting.
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport: { width: 390, height: 844 },
  });
  const theirs = await context.newPage();
  await signIn(theirs, email);
  await theirs.goto("/tasks");
  await expect(theirs.getByRole("link", { name: "Set up your laptop" }).first()).toBeVisible();
  await expect(theirs.getByRole("link", { name: "First small fix" }).first()).toBeVisible();
  await theirs.getByRole("link", { name: "Set up your laptop" }).first().click();
  await expect(theirs.getByText("Install Node")).toBeVisible();
  await expect(theirs.getByText("Get the app running locally.")).toBeVisible();
  await theirs.evaluate(() => document.fonts.ready);
  await theirs.screenshot({ path: "tmp/playbook-first-task-390-light.png" });

  await context.close();
});
