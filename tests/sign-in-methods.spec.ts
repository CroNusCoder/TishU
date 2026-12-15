import { expect, type Page, test } from "@playwright/test";
import { chooseGoogleAccount, e2eEmail } from "./helpers";

// Step 5.03: Microsoft, the email code, your ways in, and the team's choice of ways in.

const ORIGIN = { origin: "http://localhost:5173" };

async function shots(page: Page, name: string) {
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.screenshot({ path: `tmp/${name}-${width}-${scheme}.png`, fullPage: true });
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
}

async function chooseMicrosoftAccount(page: Page, email: string) {
  await page.getByRole("link", { name: "Continue with Microsoft" }).click();
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByRole("button", { name: "Continue" }).click();
}

test("Microsoft and Google with one address make one account, and a way in can be removed", async ({
  browser,
  request,
}) => {
  const created = await request.post("/api/members", {
    headers: ORIGIN,
    data: {
      name: `Two Ways ${Date.now()}`,
      email: e2eEmail(),
      role: "member",
      endsOn: "2099-01-31",
    },
  });
  expect(created.status()).toBe(201);
  const { member } = (await created.json()) as { member: { email: string } };

  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  await page.goto("/signin");
  await shots(page, "signin-methods");
  await chooseMicrosoftAccount(page, member.email);
  await expect(page).toHaveURL(/\/welcome$/);

  await page.goto("/team");
  await page.getByRole("button", { name: "Sign out this device" }).click();
  await expect(page).toHaveURL(/\/signin(\?.*)?$/);
  await chooseGoogleAccount(page, member.email);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Due soon");

  await page.goto("/team");
  const ways = page.getByTestId("sign-in-method");
  await expect(ways).toHaveCount(2);
  await expect(ways.filter({ hasText: "This device" })).toContainText("Google");
  await page.getByTestId("sign-in-methods").scrollIntoViewIfNeeded();
  await shots(page, "sign-in-methods");

  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Remove Microsoft" }).click();
  await expect(ways).toHaveCount(1);
  // The last way in has no Remove button.
  await expect(page.getByRole("button", { name: /^Remove / })).toHaveCount(0);
  await context.close();
});

test.describe("email code", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("asks for the address, then the code, and says plainly what went wrong", async ({
    page,
  }) => {
    // Email isn't set up on a developer's machine, so the server's answers are stood in for here.
    await page.route("**/api/auth/options", (route) =>
      route.fulfill({ json: { google: true, microsoft: true, email: true } }),
    );
    await page.route("**/api/auth/email/start", (route) => route.fulfill({ json: { ok: true } }));
    let tries = 0;
    await page.route("**/api/auth/email/verify", (route) => {
      tries += 1;
      return tries === 1
        ? route.fulfill({
            status: 400,
            json: {
              error: "wrong_code",
              message: "That code didn't work. Check it, or ask for a new one.",
              requestId: "abcd1234",
            },
          })
        : route.fulfill({ json: { next: "/signin?error=method_not_allowed&allowed=google" } });
    });

    await page.goto("/signin");
    await page.getByLabel("Or get a code by email").fill("someone@example.com");
    await page.getByRole("button", { name: "Email me a code" }).click();
    await expect(page.getByText("someone@example.com")).toBeVisible();
    await shots(page, "signin-code");

    const code = page.getByLabel("Six-digit code");
    await code.fill("12 34 56");
    await expect(code).toHaveValue("123456");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("alert")).toContainText("That code didn't work.");

    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/error=method_not_allowed/);
    await expect(page.getByRole("alert")).toHaveText(
      "Your team doesn’t use that way to sign in. Use Google instead.",
    );
  });
});

test("an owner sees the team's ways in and can't turn them all off", async ({ page }) => {
  await page.goto("/team");
  const section = page.getByTestId("team-sign-in");
  await expect(section).toBeVisible();
  for (const label of ["Google", "Microsoft", "Email code"]) {
    await expect(section.getByLabel(label)).toBeChecked();
  }
  await section.getByLabel("Email code").uncheck();
  await expect(section).toContainText(
    "Anyone signed in with Email code is signed out of this team.",
  );
  await section.getByLabel("Google").uncheck();
  await section.getByLabel("Microsoft").uncheck();
  await expect(section).toContainText("Keep at least one way to sign in.");
  await expect(section.getByRole("button", { name: "Save" })).toBeDisabled();
  await section.scrollIntoViewIfNeeded();
  await shots(page, "team-sign-in");
});
