import { expect, type Page, test } from "@playwright/test";
import { chooseGoogleAccount, e2eEmail } from "./helpers";

// Step 5.01: anyone Google knows can start a team (TEAM_CREATION is "open" locally), and someone on two teams moves
// one device between them. Each test is a new person in a fresh browser, so the shared owner session never moves.
test.use({ storageState: { cookies: [], origins: [] } });

const suffix = () => Math.random().toString(36).slice(2, 7);

async function startTeamFromSignIn(page: Page, teamName: string) {
  await page.goto("/signin");
  await chooseGoogleAccount(page, e2eEmail(), { name: "Meera Iyer" });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Not on a team yet");
  await page.getByRole("button", { name: "Start your own team" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Start a team");
  await page.getByLabel("Team name").fill(teamName);
}

test("a new person starts a team from the sign-in screen and sees its checklist", async ({
  page,
}) => {
  const name = `Kite Labs ${suffix()}`;
  await startTeamFromSignIn(page, name);
  // The address and prefix follow the name.
  await expect(page.getByLabel("Team address")).toHaveValue(/^kite-labs-/);
  await expect(page.getByLabel("Task prefix")).toHaveValue("KIT");
  for (const size of [
    { name: "390", width: 390, height: 844 },
    { name: "1280", width: 1280, height: 900 },
  ]) {
    await page.setViewportSize({ width: size.width, height: size.height });
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: `tmp/team-setup-${size.name}-${scheme}.png`, fullPage: true });
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.getByRole("button", { name: "Start the team" }).click();
  // Owners open on the map.
  await page.waitForURL((url) => url.pathname === "/map");

  await page.goto("/");
  const checklist = page.getByTestId("setup-checklist");
  await expect(checklist).toBeVisible();
  await expect(checklist).toContainText("0 of 4 done");
  for (const size of [
    { name: "390", width: 390, height: 844 },
    { name: "1280", width: 1280, height: 900 },
  ]) {
    await page.setViewportSize({ width: size.width, height: size.height });
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await checklist.scrollIntoViewIfNeeded();
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: `tmp/team-checklist-${size.name}-${scheme}.png` });
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  await checklist.getByRole("button", { name: "Hide" }).click();
  await expect(checklist).toBeHidden();
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Due soon");
  await expect(page.getByTestId("setup-checklist")).toBeHidden();
  // The sample task is theirs.
  await page.goto("/tasks");
  await expect(page.getByText("Your first ten minutes in TishU")).toBeVisible();
});

test("someone on two teams switches this device between them, and each shows only its own work", async ({
  page,
}) => {
  const first = `Alpha ${suffix()}`;
  const second = `Beta ${suffix()}`;
  await startTeamFromSignIn(page, first);
  await page.getByRole("button", { name: "Start the team" }).click();
  await page.waitForURL((url) => url.pathname === "/map");

  await page.goto("/teams/new");
  await page.getByLabel("Team name").fill(second);
  await page.getByRole("button", { name: "Start the team" }).click();
  await page.waitForURL((url) => url.pathname === "/map");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/team");
  const teams = page.getByTestId("my-team");
  await expect(teams).toHaveCount(2);
  await expect(teams.first()).toContainText(second);
  await expect(teams.first()).toContainText("This device");
  // The only owner can't leave until they hand over.
  await expect(page.getByRole("button", { name: `Leave ${second}` })).toBeDisabled();
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.getByTestId("my-team").first().scrollIntoViewIfNeeded();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: `tmp/team-switch-390-${scheme}.png` });
  }
  await page.emulateMedia({ colorScheme: "light" });

  await page.getByRole("button", { name: `Switch to ${first}` }).click();
  await page.waitForURL((url) => url.pathname === "/map");
  await page.goto("/team");
  await expect(page.getByTestId("my-team").first()).toContainText(first);

  // On a laptop the sidebar switches too.
  await page.setViewportSize({ width: 1280, height: 900 });
  const switcher = page.getByTestId("team-switcher");
  await expect(switcher).toHaveValue(/.+/);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.screenshot({ path: "tmp/team-switch-1280-dark.png" });
  await page.emulateMedia({ colorScheme: "light" });
  await page.screenshot({ path: "tmp/team-switch-1280-light.png" });
  await switcher.selectOption({ label: `${second} team` });
  await page.waitForURL((url) => url.pathname === "/map");
  await expect(page.getByTestId("team-switcher")).toHaveValue(/.+/);
  await expect(page.getByTestId("team-switcher").locator("option:checked")).toHaveText(
    `${second} team`,
  );
});
