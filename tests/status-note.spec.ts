import { type Browser, expect, type Page, test } from "@playwright/test";
import { signIn } from "./helpers";

// Step 5.08: the status note. A real note would show on every screen of every test running at the same time, so the
// console's save and the app's note answer from sample data here; the worker's own tests
// (apps/worker/test/monitor.test.ts) set and clear it for real.

const OPERATOR = "operator@tishu.local";
const NOTE = "Email is slow today. We're on it. <b>This stays text.</b>";

async function freshPage(browser: Browser, viewport = { width: 390, height: 844 }) {
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport,
  });
  return { context, page: await context.newPage() };
}

async function signInAsOperator(page: Page) {
  await page.goto("/operator");
  await page.getByRole("link", { name: "Sign in with Google" }).click();
  await page.getByLabel("Email", { exact: true }).fill(OPERATOR);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL((url) => url.pathname === "/operator");
  await expect(page.getByText(`Signed in as ${OPERATOR}`)).toBeVisible();
}

/** Every /api/status answer in this page shows `note`. */
async function withNote(page: Page, level: "info" | "warning") {
  await page.route("**/api/status", (route) =>
    route.fulfill({ json: { note: { message: NOTE, level, updatedAt: Date.now() } } }),
  );
}

test.describe("status note", () => {
  test("an operator sets and clears it from the console", async ({ browser }) => {
    const { context, page } = await freshPage(browser);
    try {
      await page.route("**/api/status", (route) => route.fulfill({ json: { note: null } }));
      await page.route("**/api/operator/status", async (route) => {
        expect(route.request().postDataJSON()).toEqual({ message: NOTE, level: "warning" });
        await route.fulfill({
          json: { note: { message: NOTE, level: "warning", updatedAt: Date.now() } },
        });
      });
      await page.route("**/api/operator/status/clear", (route) =>
        route.fulfill({ json: { note: null } }),
      );
      await signInAsOperator(page);
      await page.getByRole("tab", { name: "Status" }).click();
      await expect(page.getByText("No note. The app shows nothing.")).toBeVisible();
      const save = page.getByRole("button", { name: "Save the note" });
      await expect(save).toBeDisabled();
      await page.getByLabel("Message").fill(NOTE);
      await page.getByLabel("Kind").selectOption("warning");
      await save.click();
      await expect(page.getByText("Saved. It shows in the app now.")).toBeVisible();
      await expect(page.getByTestId("status-note")).toHaveText(NOTE);
      await page.getByRole("button", { name: "Clear the note" }).click();
      await expect(page.getByText("No note. The app shows nothing.")).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test("everyone signed in sees it on every screen, as plain text", async ({ browser }) => {
    const { context, page } = await freshPage(browser);
    try {
      await signIn(page, "asha.rao@example.com");
      await withNote(page, "info");
      for (const path of ["/", "/tasks", "/team"]) {
        await page.goto(path);
        await expect(page.getByTestId("status-note")).toHaveText(NOTE);
      }
      await expect(page.getByTestId("status-note").locator("b")).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  // No design file: screenshots at both sizes in both themes, for the owner to approve.
  test("screenshots of the note and the console's Status tab", async ({ browser }) => {
    test.setTimeout(120_000);
    for (const size of [
      { name: "390", width: 390, height: 844 },
      { name: "1280", width: 1280, height: 860 },
    ]) {
      const member = await freshPage(browser, size);
      try {
        await signIn(member.page, "asha.rao@example.com");
        for (const level of ["info", "warning"] as const) {
          await member.page.unrouteAll();
          await withNote(member.page, level);
          for (const scheme of ["light", "dark"] as const) {
            await member.page.emulateMedia({ colorScheme: scheme });
            await member.page.goto("/");
            await member.page.getByTestId("status-note").waitFor();
            await member.page.evaluate(() => document.fonts.ready);
            await member.page.screenshot({
              path: `tmp/status-note-${level}-${size.name}-${scheme}.png`,
            });
          }
        }
      } finally {
        await member.context.close();
      }

      const operator = await freshPage(browser, size);
      try {
        await withNote(operator.page, "warning");
        await signInAsOperator(operator.page);
        await operator.page.getByRole("tab", { name: "Status" }).click();
        for (const scheme of ["light", "dark"] as const) {
          await operator.page.emulateMedia({ colorScheme: scheme });
          await operator.page.getByTestId("status-note").waitFor();
          await operator.page.evaluate(() => document.fonts.ready);
          await operator.page.screenshot({
            path: `tmp/operator-status-${size.name}-${scheme}.png`,
            fullPage: true,
          });
        }
      } finally {
        await operator.context.close();
      }
    }
  });
});
