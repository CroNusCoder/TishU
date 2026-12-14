import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

// Step 3.03. The seed has two of this quarter's goals. No design file: the screens are saved at 390 and 1280, light and
// dark, for the owner's review (the no-design rule).

test("an owner sees the quarter's goals, adds one and archives it; a member only reads them", async ({
  page,
  browser,
}) => {
  for (const width of [390, 1280]) {
    for (const scheme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/goals");
      await expect(page.getByRole("heading", { name: "Goals", level: 1 })).toBeVisible();
      await expect(page.getByTestId("goal")).toHaveCount(2);
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: `tmp/goals-${width}-${scheme}.png`, fullPage: true });
      await page.goto("/goals/new");
      await expect(page.getByRole("heading", { name: "Add a goal" })).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: `tmp/goal-form-${width}-${scheme}.png`, fullPage: true });
    }
  }

  // The Team screen leads there on phones.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/team");
  await page.getByRole("link", { name: "Goals", exact: true }).click();
  await expect(page).toHaveURL(/\/goals$/);
  await expect(page.getByTestId("goal-limit")).toHaveText(/^2 of 5 active goals\./);

  // The seeded at-risk goal comes first.
  await expect(page.getByTestId("goal").first()).toContainText("Run the first public contest");
  await expect(
    page.getByRole("progressbar", { name: "Run the first public contest: progress" }),
  ).toHaveAttribute("aria-valuenow", "30");

  await page.getByRole("link", { name: "Add a goal" }).click();
  await page.getByLabel("Goal", { exact: true }).fill("Hire two more interns");
  await page.getByLabel(/Why it matters/).fill("So the labs can open **on time**.");
  await page.getByText("Set by hand").click();
  await page.getByLabel("How far along, in percent").fill("15");
  await page.getByLabel("Owner").selectOption({ label: "Owner" });
  await page.getByRole("button", { name: "Add goal" }).click();
  await expect(page).toHaveURL(/\/goals\?quarter=/);
  const added = page.getByTestId("goal").filter({ hasText: "Hire two more interns" });
  await expect(added).toContainText("Progress set by hand");
  await expect(added.locator("strong")).toHaveText("on time");
  await expect(page.getByTestId("goal-limit")).toHaveText(/^3 of 5 active goals\./);

  await page.getByRole("link", { name: "Edit Hire two more interns" }).click();
  await page.getByRole("button", { name: "Archive", exact: true }).click();
  await page.getByRole("button", { name: "Archive goal" }).click();
  await expect(page.getByTestId("goal")).toHaveCount(2);
  await expect(page.getByTestId("goal-limit")).toHaveText(/^2 of 5 active goals\./);

  // A member reads the goals, with no way to change them.
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport: { width: 390, height: 844 },
  });
  const member = await context.newPage();
  await signIn(member, "asha.rao@example.com");
  await member.goto("/goals");
  await expect(member.getByTestId("goal")).toHaveCount(2);
  await expect(member.getByRole("link", { name: "Add a goal" })).toHaveCount(0);
  await expect(member.getByRole("link", { name: /^Edit / })).toHaveCount(0);
  await context.close();
});
