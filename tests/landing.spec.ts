import { gzipSync } from "node:zlib";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

// Step 1.18: the public page signed-out visitors see at `/`, and its waitlist.

const HEADING = "Know what your team is doing, in one screen.";

test.use({ storageState: { cookies: [], origins: [] } });

async function seriousIssues(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  return violations
    .filter((issue) => issue.impact === "serious" || issue.impact === "critical")
    .map((issue) => `${issue.id}: ${issue.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

test("a signed-out visitor sees the promise, the screenshots, what's live and what's coming", async ({
  page,
}) => {
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  await page.goto("/");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(HEADING);
  await expect(page.getByRole("navigation")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/signin");

  const shots = page.getByTestId("landing-shot");
  await expect(shots).toHaveCount(3);
  for (const shot of await shots.all()) {
    await shot.scrollIntoViewIfNeeded();
    await expect(shot).toHaveJSProperty("complete", true);
    expect(await shot.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  }
  await expect(page.getByRole("heading", { name: "Live now" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Coming" })).toBeVisible();

  // Nothing from another site: no scripts, fonts, trackers or images from anywhere else.
  expect(requests.filter((url) => !url.startsWith("http://localhost:"))).toEqual([]);
  expect(await seriousIssues(page)).toEqual([]);

  for (const [width, height] of [
    [390, 844],
    [1280, 860],
  ] as const) {
    await page.setViewportSize({ width, height });
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: `tmp/landing-${width}-${theme}.png`, fullPage: true });
    }
  }
  await page.emulateMedia({ colorScheme: "dark" });
  expect(await seriousIssues(page)).toEqual([]);
});

test("a signed-in person going to / gets their home, not the public page", async ({ browser }) => {
  const context = await browser.newContext({
    storageState: "tmp/e2e-admin.json",
    baseURL: "http://localhost:5173",
  });
  const page = await context.newPage();
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Due soon");
  await expect(page.getByText(HEADING)).toHaveCount(0);
  await context.close();
});

test("joining the waitlist: keyboard only, the bot field is out of reach, and the answer is the same twice", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("link", { name: "Join the waitlist" }).click();
  await expect(page).toHaveURL(/#waitlist$/);

  const form = page.getByRole("form", { name: "Join the waitlist" });
  await expect(form).toContainText("We keep your email, your team size and your note");
  // The honeypot is never shown and never reached with Tab.
  const trap = page.locator('input[name="website"]');
  await expect(trap).toHaveAttribute("tabindex", "-1");
  await expect(trap).not.toBeInViewport();

  const email = `waitlist-${Date.now()}@example.com`;
  await form.getByLabel("Work email").fill(email);
  await form.getByLabel("2 to 5 people").check();
  await form.getByLabel(/Anything we should know/).fill("We run a coding lab with six interns.");
  for (const button of await form.getByRole("radio").all()) {
    expect((await button.locator("xpath=..").boundingBox())?.height).toBeGreaterThanOrEqual(44);
  }
  await form.getByLabel(/Anything we should know/).press("Tab");
  await expect(form.getByRole("button", { name: "Join the waitlist" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status")).toContainText("You’re on the list");
  await page.screenshot({ path: "tmp/landing-joined-390-light.png" });

  // Signing up again looks the same, so nobody can find out who's on the list.
  await page.reload();
  const again = page.getByRole("form", { name: "Join the waitlist" });
  await again.getByLabel("Work email").fill(email.toUpperCase());
  await again.getByLabel("Just me").check();
  await again.getByRole("button", { name: "Join the waitlist" }).click();
  await expect(page.getByRole("status")).toContainText("You’re on the list");
});

test("the page weighs under 300 KB, compressed, without the screenshots", async ({ page }) => {
  const sizes: { url: string; bytes: number }[] = [];
  page.on("response", async (response) => {
    const url = new URL(response.url());
    if (url.pathname.startsWith("/landing/") || response.status() >= 300) return;
    const body = await response.body().catch(() => null);
    if (body) sizes.push({ url: url.pathname, bytes: gzipSync(body).length });
  });
  // The built app, as the Worker serves it: the dev server's unbundled modules would say nothing useful.
  await page.goto("http://localhost:8787/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(HEADING);
  await page.waitForLoadState("networkidle");
  const total = sizes.reduce((sum, file) => sum + file.bytes, 0);
  console.log(
    `Landing page weight: ${(total / 1024).toFixed(1)} KB gzipped in ${sizes.length} files\n` +
      sizes
        .sort((a, b) => b.bytes - a.bytes)
        .map((file) => `  ${(file.bytes / 1024).toFixed(1)} KB ${file.url}`)
        .join("\n"),
  );
  expect(total).toBeLessThan(300 * 1024);
});
