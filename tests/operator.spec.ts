import { type Browser, expect, type Page, test } from "@playwright/test";
import { signIn } from "./helpers";

// Step 5.07: the operator console. Locally OPERATOR_EMAILS is operator@tishu.local (scripts/ensure-dev-vars.mjs), and
// the stand-in for Google signs in as any address. Suspending the shared seeded team would break other tests running
// at the same time, so the suspend and restore here answer from sample data; the worker's own tests
// (apps/worker/test/operator.test.ts) do it for real.

const OPERATOR = "operator@tishu.local";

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

test.describe("operator console", () => {
  test("is only a sign-in button for a team member, and turns other addresses away", async ({
    browser,
  }) => {
    const { context, page } = await freshPage(browser);
    try {
      await signIn(page, "asha.rao@example.com");
      await page.goto("/operator");
      await expect(page.getByTestId("operator-signed-out")).toBeVisible();
      await expect(page.getByTestId("operator-team")).toHaveCount(0);
      // Signing in to the console as a team member's address fails like any failed sign-in.
      await page.getByRole("link", { name: "Sign in with Google" }).click();
      await page.getByLabel("Email", { exact: true }).fill("asha.rao@example.com");
      await page.getByRole("button", { name: "Continue" }).click();
      await page.waitForURL((url) => url.pathname === "/signin");
      expect(new URL(page.url()).searchParams.get("error")).toBe("failed");
    } finally {
      await context.close();
    }
  });

  test("shows teams as numbers, the waitlist and the log", async ({ browser }) => {
    const { context, page } = await freshPage(browser);
    try {
      await signInAsOperator(page);
      const kovaan = page.getByTestId("operator-team").filter({ hasText: "Kovaan" });
      await expect(kovaan).toBeVisible();
      await expect(kovaan).toContainText("Members");
      await expect(kovaan).toContainText("AI this month");
      // Never the team's work.
      await expect(page.getByText("The weekly review goes out on Mondays")).toHaveCount(0);
      await expect(page.getByText("Asha Rao")).toHaveCount(0);

      await page.getByRole("tab", { name: "Waitlist" }).click();
      await expect(page.getByRole("button", { name: "Waiting" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await page.getByRole("tab", { name: "Log" }).click();
      await expect(page.getByTestId("operator-log-line").first()).toContainText("Signed in");

      await page.getByRole("button", { name: "Sign out" }).click();
      await expect(page.getByTestId("operator-signed-out")).toBeVisible();
      await page.reload();
      await expect(page.getByTestId("operator-signed-out")).toBeVisible();
      // The app itself never got a session from the console's sign-in.
      await page.goto("/");
      await page.waitForURL((url) => url.pathname === "/" || url.pathname === "/signin");
      await expect(page.getByRole("link", { name: /Continue with Google/ })).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test("suspending asks for a reason, and the team sees a banner", async ({ browser }) => {
    const { context, page } = await freshPage(browser);
    try {
      await signInAsOperator(page);
      const card = page.getByTestId("operator-team").filter({ hasText: "Kovaan" });
      await page.route("**/api/operator/teams/*/suspend", async (route) => {
        const body = route.request().postDataJSON() as { reason: string };
        expect(body.reason).toBe("Checking a report");
        await route.fulfill({
          json: {
            team: { ...(await teamSample(page)), suspendedAt: Date.now() },
          },
        });
      });
      await card.getByRole("button", { name: "Suspend" }).click();
      const submit = card.getByRole("button", { name: "Suspend team" });
      await expect(submit).toBeDisabled();
      await card.getByLabel("Reason, for the operator log").fill("Checking a report");
      await submit.click();
      await expect(card.getByText("Suspended", { exact: true })).toBeVisible();
      await expect(card.getByRole("button", { name: "Restore" })).toBeVisible();
    } finally {
      await context.close();
    }

    // What a person in a suspended team sees.
    const member = await freshPage(browser);
    try {
      await signIn(member.page, "asha.rao@example.com");
      await asSuspended(member.page);
      await member.page.goto("/");
      await expect(member.page.getByTestId("suspended-banner")).toBeVisible();
    } finally {
      await member.context.close();
    }
  });

  // No design file: screenshots at both sizes in both themes, for the owner to approve.
  test("screenshots of the console and the suspended banner", async ({ browser }) => {
    test.setTimeout(120_000);
    for (const size of [
      { name: "390", width: 390, height: 844 },
      { name: "1280", width: 1280, height: 860 },
    ]) {
      const { context, page } = await freshPage(browser, size);
      try {
        for (const scheme of ["light", "dark"] as const) {
          await page.emulateMedia({ colorScheme: scheme });
          await page.goto("/operator");
          await page.getByTestId("operator-signed-out").waitFor();
          await page.evaluate(() => document.fonts.ready);
          await page.screenshot({ path: `tmp/operator-signed-out-${size.name}-${scheme}.png` });
        }
        await signInAsOperator(page);
        for (const scheme of ["light", "dark"] as const) {
          await page.emulateMedia({ colorScheme: scheme });
          await page.getByTestId("operator-team").first().waitFor();
          await page.evaluate(() => document.fonts.ready);
          await page.screenshot({ path: `tmp/operator-teams-${size.name}-${scheme}.png` });
          const card = page.getByTestId("operator-team").filter({ hasText: "Kovaan" });
          await card.getByRole("button", { name: "Grant plan" }).click();
          await page.screenshot({ path: `tmp/operator-grant-${size.name}-${scheme}.png` });
          await card.getByRole("button", { name: "Cancel" }).click();
          await page.getByRole("tab", { name: "Log" }).click();
          await page.getByTestId("operator-log-line").first().waitFor();
          await page.screenshot({ path: `tmp/operator-log-${size.name}-${scheme}.png` });
          await page.getByRole("tab", { name: "Teams" }).click();
        }
      } finally {
        await context.close();
      }
    }
    const member = await freshPage(browser);
    try {
      await signIn(member.page, "asha.rao@example.com");
      await asSuspended(member.page);
      for (const scheme of ["light", "dark"] as const) {
        await member.page.emulateMedia({ colorScheme: scheme });
        await member.page.goto("/");
        await member.page.getByTestId("suspended-banner").waitFor();
        await member.page.evaluate(() => document.fonts.ready);
        await member.page.screenshot({ path: `tmp/suspended-390-${scheme}.png` });
      }
    } finally {
      await member.context.close();
    }
  });
});

/** The seeded team's own summary, read from the console, to answer a suspend with. */
async function teamSample(page: Page) {
  const res = await page.request.get("/api/operator/teams?q=Kovaan");
  const body = (await res.json()) as { teams: Record<string, unknown>[] };
  return body.teams[0] ?? {};
}

/** The team as if an operator had suspended it. */
async function asSuspended(page: Page) {
  await page.route("**/api/me", async (route) => {
    const res = await route.fetch();
    const me = (await res.json()) as Record<string, unknown>;
    await route.fulfill({ response: res, json: { ...me, suspended: true } });
  });
}
