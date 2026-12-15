import { expect, type Page, test } from "@playwright/test";

/** A new team: everything else stays real, but the app is told there are no projects yet. */
async function noProjectsYet(page: Page) {
  for (const path of ["**/api/me", "**/api/members/options"]) {
    await page.route(path, async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as Record<string, unknown>;
      await route.fulfill({ response, json: { ...body, projects: [] } });
    });
  }
}

test.describe("on a laptop", () => {
  test.use({ viewport: { width: 1280, height: 860 } });

  test("an admin reaches members and projects from the sidebar, and the map from Main", async ({
    page,
  }) => {
    await page.goto("/");
    await page.getByRole("heading", { name: "Due soon" }).waitFor();
    const admin = page.getByRole("navigation", { name: "Admin" });
    await expect(admin.getByRole("link")).toHaveText(["Members", "Projects"]);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: "tmp/admin-links-1280-home.png" });

    const main = page.getByRole("navigation", { name: "Main" });
    await main.getByRole("link", { name: "Map" }).click();
    // "Project map", or "<name> project map" while the team has a single top-level project: other specs can change that.
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/(^|\s)project map$/i);
    await expect(main.getByRole("link", { name: "Map" })).toHaveAttribute("aria-current", "page");

    await admin.getByRole("link", { name: "Projects" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Projects");
    // One sidebar everywhere: the Admin section stays, with the current page lit.
    await expect(admin.getByRole("link", { name: "Projects" })).toHaveAttribute(
      "aria-current",
      "page",
    );

    await page.goto("/tasks");
    await page
      .getByRole("navigation", { name: "Admin" })
      .getByRole("link", { name: "Members" })
      .click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Members");
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  // A faked response may still be on its way when a test ends.
  test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

  test("an admin reaches them from the Team tab", async ({ page }) => {
    await page.goto("/team");
    const section = page.locator("section", {
      has: page.getByRole("heading", { name: "Admin", exact: true }),
    });
    await expect(section.getByRole("link")).toHaveText([
      "Members",
      "Projects",
      "Project map",
      "Issue a certificate",
      "AI use",
      "Plan and usage",
    ]);
    for (const link of await section.getByRole("link").all()) {
      expect((await link.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    }
    await section.scrollIntoViewIfNeeded();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: "tmp/admin-links-390-team.png" });

    await section.getByRole("link", { name: "Projects" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Projects");

    await page.goto("/team");
    await section.getByRole("link", { name: "Members" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Members");
  });

  test("an admin with no projects gets a button on Home and on New task", async ({ page }) => {
    await noProjectsYet(page);
    await page.goto("/");
    const card = page.getByRole("link", { name: /Create your first project/ });
    await expect(card).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: "tmp/admin-links-390-home-empty.png" });
    await card.click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Projects");

    await page.goto("/tasks/new");
    await expect(page.getByText("Ask an admin to add you")).toHaveCount(0);
    await page.getByRole("link", { name: "Create a project first" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Projects");
  });

  test("Add member has the button too, when there are no projects", async ({ page }) => {
    await noProjectsYet(page);
    await page.goto("/admin");
    await page.getByRole("button", { name: "+ Add member" }).click();
    await page.getByRole("link", { name: "Create a project first" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Projects");
  });

  test("with projects, Home has no first-project card", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("heading", { name: "Due soon" }).waitFor();
    await expect(page.getByRole("link", { name: /Create your first project/ })).toHaveCount(0);
  });
});
