import { expect, type Page, test } from "@playwright/test";

// Step 1.08: the built app, served by the Worker with apps/web/public/_headers, runs under its CSP.
test.describe("on the built app", () => {
  test.use({ baseURL: "http://localhost:8787", viewport: { width: 1280, height: 800 } });

  function watchForViolations(page: Page) {
    const found: string[] = [];
    page.on("console", (message) => {
      if (/Content Security Policy|Refused to/i.test(message.text())) found.push(message.text());
    });
    page.on("pageerror", (error) => found.push(error.message));
    return found;
  }

  test("pages and API answers carry the security headers", async ({ page, request }) => {
    const res = await page.goto("/");
    const headers = res?.headers() ?? {};
    expect(headers["content-security-policy"]).toContain("default-src 'none'");
    expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["referrer-policy"]).toBe("no-referrer");

    const api = await request.get("/api/health");
    expect(api.headers()["content-security-policy"]).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );
    expect(api.headers()["referrer-policy"]).toBe("no-referrer");
  });

  test("the main screens show with no CSP errors in the console", async ({ page }) => {
    const violations = watchForViolations(page);
    await page.addInitScript(() => {
      document.addEventListener("securitypolicyviolation", (event) =>
        console.error(`Refused to load ${event.blockedURI} (${event.violatedDirective})`),
      );
    });
    for (const [path, ready] of [
      ["/", "Due soon"],
      ["/tasks", "Tasks"],
      ["/prompts", "Prompts"],
      ["/team", "Team"],
      ["/map", "Project map"],
      ["/certificates", "Certificates"],
    ] as const) {
      await page.goto(path);
      await expect(page.getByRole("heading", { name: ready }).first()).toBeVisible();
    }
    expect(violations).toEqual([]);
  });

  test("signed out, the sign-in screen has no CSP errors either", async ({ browser }) => {
    const context = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      baseURL: "http://localhost:8787",
    });
    const page = await context.newPage();
    const violations = watchForViolations(page);
    await page.goto("/signin");
    await expect(page.getByText("Join your team")).toBeVisible();
    expect(violations).toEqual([]);
    await context.close();
  });
});
