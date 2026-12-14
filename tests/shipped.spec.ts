import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

// Step 3.05. The seed has two approvals this team week (one with a "Nice work" from Dev) and six working days of
// check-ins from Asha. No design file: the screens are saved at 390 and 1280, light and dark, for the owner's review.

test("a member sees their streak and the shipped wall, reacts, and an owner can turn streaks off", async ({
  page,
  browser,
}) => {
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport: { width: 390, height: 844 },
  });
  const member = await context.newPage();
  await signIn(member, "asha.rao@example.com");

  for (const width of [390, 1280]) {
    for (const scheme of ["light", "dark"] as const) {
      await member.setViewportSize({ width, height: 900 });
      await member.emulateMedia({ colorScheme: scheme });
      await member.goto("/");
      await expect(member.getByTestId("home-streak")).toHaveText(
        /Your streak: \d+\+? days? in a row/,
      );
      await member.evaluate(() => document.fonts.ready);
      await member.screenshot({ path: `tmp/streak-${width}-${scheme}.png`, fullPage: true });
      await member.goto("/shipped");
      await expect(
        member.getByRole("heading", { name: "Shipped this week", level: 1 }),
      ).toBeVisible();
      await expect(member.getByTestId("shipped-item").first()).toBeVisible();
      await member.evaluate(() => document.fonts.ready);
      await member.screenshot({ path: `tmp/shipped-${width}-${scheme}.png`, fullPage: true });
    }
  }

  // Asha's own approved work is on the wall, with its note's first line, and she can say "Nice work" and take it back.
  await member.setViewportSize({ width: 390, height: 844 });
  await member.emulateMedia({ colorScheme: "light" });
  const judge = member.getByTestId("shipped-item").filter({ hasText: "Test the Python judge" });
  await expect(judge).toContainText("Ran all 40 sample programs through the judge.");
  await expect(judge).not.toContainText("Two time limits were too tight.");
  const nice = judge.getByRole("button", { name: /^Nice work( · \d+)? on Test the Python judge/ });
  const before = await nice.getAttribute("aria-pressed");
  await nice.click();
  await expect(nice).toHaveAttribute("aria-pressed", before === "true" ? "false" : "true");
  await nice.click();
  await expect(nice).toHaveAttribute("aria-pressed", before ?? "false");

  // The owner sees both approvals, and switches streaks off for the team, then back on.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/shipped");
  await expect(
    page.getByTestId("shipped-item").filter({ hasText: "Publish the lab overview page" }),
  ).toBeVisible();
  await expect(
    page.getByTestId("shipped-item").filter({ hasText: "Test the Python judge" }),
  ).toBeVisible();

  await page.goto("/team");
  const streaks = page.getByLabel("Show check-in streaks");
  await expect(streaks).toBeChecked();
  await streaks.click();
  await expect(streaks).not.toBeChecked();
  await member.goto("/");
  await expect(member.getByTestId("home-streak")).toHaveCount(0);
  await streaks.click();
  await expect(streaks).toBeChecked();
  await member.reload();
  await expect(member.getByTestId("home-streak")).toBeVisible();
  await context.close();
});
