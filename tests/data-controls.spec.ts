import { type Browser, expect, type Page, test } from "@playwright/test";
import { signIn } from "./helpers";

// Step 5.06: exports, deleting the team, removing a former member's data, and the public legal pages. Deleting the
// shared seeded team would break every other test, so the deletion notice uses sample answers; the worker's own tests
// cover the real thing.

async function memberPage(browser: Browser, viewport = { width: 390, height: 844 }) {
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport,
  });
  const page = await context.newPage();
  await signIn(page, "asha.rao@example.com");
  return { context, page };
}

const DUE_AT = Date.UTC(2027, 0, 14, 18, 30);

/** The team as if its owner had asked to delete it. */
async function asDeleting(page: Page) {
  await page.route("**/api/me", async (route) => {
    const res = await route.fetch();
    const me = (await res.json()) as Record<string, unknown>;
    await route.fulfill({
      response: res,
      json: { ...me, deletion: { requestedAt: DUE_AT - 30 * 86_400_000, dueAt: DUE_AT } },
    });
  });
}

test.describe("data controls", () => {
  test("anyone can download their own data as a zip", async ({ browser }) => {
    test.setTimeout(60_000);
    const { context, page } = await memberPage(browser);
    try {
      await page.goto("/team");
      const card = page.getByTestId("export-personal");
      await card.getByRole("button", { name: "Download my data" }).click();
      const download = card.getByRole("button", { name: "Download the zip" });
      await expect(download).toBeVisible({ timeout: 30_000 });
      await expect(card).toContainText("You can download it until");
      const [file] = await Promise.all([page.waitForEvent("download"), download.click()]);
      expect(file.suggestedFilename()).toMatch(/^tishu-my-data-\d{4}-\d{2}-\d{2}\.zip$/);
      expect(new URL(file.url()).host).toBe("files.localhost:8787");
      // Only owners see the team's export and the delete button.
      await expect(page.getByTestId("export-team")).toHaveCount(0);
      await expect(page.getByTestId("delete-team")).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test("the owner can export the team", async ({ page }) => {
    test.setTimeout(90_000);
    await page.goto("/team");
    const card = page.getByTestId("export-team");
    await card.getByRole("button", { name: "Export the team" }).click();
    await expect(card.getByRole("button", { name: "Download the zip" })).toBeVisible({
      timeout: 60_000,
    });
  });

  test("deleting the team needs its name typed, and billing to be stopped first", async ({
    page,
  }) => {
    await page.route("**/api/team/deletion", (route) =>
      route.fulfill({
        status: 409,
        json: {
          error: "billing_still_active",
          message: "Cancel the Team plan first, so you aren't charged for a team that's gone.",
        },
      }),
    );
    await page.goto("/team");
    const card = page.getByTestId("delete-team");
    await card.getByRole("button", { name: "Delete this team" }).click();
    const confirm = card.getByRole("button", { name: "Delete the team" });
    await expect(confirm).toBeDisabled();
    const label = await card.locator("label").innerText();
    const teamName = /Type the team's name, (.+), to confirm/.exec(label)?.[1] ?? "";
    expect(teamName).not.toBe("");
    await card.getByRole("textbox").fill(teamName.toLowerCase());
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect(card.getByRole("alert")).toContainText("Cancel the Team plan first");
    await expect(card.getByRole("link", { name: "Go to billing" })).toBeVisible();
  });

  test("while the team is being deleted, the owner sees the date and can undo", async ({
    page,
  }) => {
    await asDeleting(page);
    let undone = false;
    await page.route("**/api/team/deletion", (route) => {
      undone = route.request().method() === "DELETE";
      return route.fulfill({ json: { deletion: null } });
    });
    await page.goto("/");
    const notice = page.getByTestId("deletion-notice");
    await expect(notice.getByRole("heading", { level: 1 })).toContainText("is being deleted");
    await expect(notice).toContainText("15 January 2027");
    await notice.getByRole("button", { name: "Undo and keep the team" }).click();
    await expect.poll(() => undone).toBe(true);
  });

  test("a member of a team being deleted can still take their data and sign out", async ({
    browser,
  }) => {
    const { context, page } = await memberPage(browser);
    try {
      await asDeleting(page);
      await page.goto("/");
      const notice = page.getByTestId("deletion-notice");
      await expect(notice).toContainText("An owner asked to delete this team");
      await expect(notice.getByRole("button", { name: "Undo and keep the team" })).toHaveCount(0);
      await expect(notice.getByTestId("export-personal")).toBeVisible();
      await notice.getByRole("button", { name: "Sign out" }).click();
      await expect(page).toHaveURL(/\/signin/);
    } finally {
      await context.close();
    }
  });

  test("a revoked member's data can be removed, with their name typed", async ({ page }) => {
    // A member of their own, revoked, so the seed's people stay as they are.
    const options = { headers: { origin: "http://localhost:5173" } };
    const created = await page.request.post("/api/members", {
      ...options,
      data: {
        name: "Leaving Person",
        email: "leaving.person@example.com",
        role: "member",
        projectIds: [],
      },
    });
    expect(created.status()).toBe(201);
    const { member } = (await created.json()) as { member: { id: string } };
    expect(
      (
        await page.request.post(`/api/members/${member.id}/revoke`, { ...options, data: {} })
      ).status(),
    ).toBe(200);

    await page.goto("/admin");
    const row = page.getByTestId("member-row").filter({ hasText: "Leaving Person" });
    await row.getByRole("button", { name: "Remove data" }).click();
    const form = page.getByTestId("erase-member");
    await form.getByRole("textbox").fill("leaving person");
    await form.getByRole("button", { name: "Remove their data" }).click();
    await expect(page.getByTestId("member-row").filter({ hasText: "Leaving Person" })).toHaveCount(
      0,
    );
    const former = page.getByTestId("member-row").filter({ hasText: "Former member" });
    await expect(former.first()).toBeVisible();
    await expect(former.first().getByRole("button", { name: "Restore" })).toHaveCount(0);
  });

  test("the legal pages are public, and What we store lists the real tables", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      baseURL: "http://localhost:5173",
    });
    const page = await context.newPage();
    try {
      await page.goto("/");
      await page.getByRole("link", { name: "Privacy" }).click();
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Privacy");
      await expect(page.getByTestId("draft-note")).toBeVisible();
      await expect(page.getByText("That is why there is no cookie banner.")).toBeVisible();
      await page.goto("/terms");
      await expect(page.getByTestId("draft-note")).toBeVisible();
      await page.goto("/what-we-store");
      expect(await page.getByTestId("stored-table").count()).toBeGreaterThan(50);
      await expect(page.getByText("Table tasks,", { exact: false })).toBeVisible();
    } finally {
      await context.close();
    }
  });

  // No design file: screenshots at both sizes in both themes, for the owner to approve.
  test("screenshots of the data screens", async ({ page }) => {
    test.setTimeout(120_000);
    for (const size of [
      { name: "390", width: 390, height: 844 },
      { name: "1280", width: 1280, height: 860 },
    ]) {
      await page.setViewportSize({ width: size.width, height: size.height });
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto("/what-we-store");
        await page.getByTestId("stored-table").first().waitFor();
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: `tmp/what-we-store-${size.name}-${scheme}.png` });
        await page.goto("/privacy");
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: `tmp/privacy-${size.name}-${scheme}.png`, fullPage: true });
        await page.goto("/team");
        await page.getByTestId("delete-team").scrollIntoViewIfNeeded();
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: `tmp/team-data-${size.name}-${scheme}.png` });
      }
    }
    await asDeleting(page);
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto("/");
      await page.getByTestId("deletion-notice").waitFor();
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: `tmp/deleting-390-${scheme}.png`, fullPage: true });
    }
  });
});
