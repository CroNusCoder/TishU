import { expect, type Page, test } from "@playwright/test";

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

async function untilControlled(page: Page) {
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
    .toBe(true);
}

test.describe("on the built app", () => {
  test.use({ baseURL: "http://localhost:8787", viewport: { width: 390, height: 844 } });

  test("Chrome says it's installable", async ({ page, context }) => {
    await page.goto("/send");
    await untilControlled(page);

    const cdp = await context.newCDPSession(page);
    const { installabilityErrors } = await cdp.send("Page.getInstallabilityErrors");
    const { url, errors, data } = await cdp.send("Page.getAppManifest");
    const manifest = JSON.parse(data ?? "{}") as Record<string, unknown>;

    console.log("INSTALLABILITY", JSON.stringify({ url, installabilityErrors, errors }));
    expect(installabilityErrors).toEqual([]);
    expect(errors).toEqual([]);
    expect(manifest).toMatchObject({
      name: "TishU",
      display: "standalone",
      start_url: "/?from=start",
      background_color: "#FBFBFA",
      theme_color: "#FBFBFA",
    });
    const icons = manifest.icons as { sizes: string; purpose?: string }[];
    expect(icons.map((icon) => icon.sizes)).toEqual(expect.arrayContaining(["192x192", "512x512"]));
    expect(icons.some((icon) => icon.purpose === "maskable")).toBe(true);
  });

  test("the service worker stores the app shell and never an API answer", async ({ page }) => {
    await page.goto("/");
    await untilControlled(page);
    await page.reload();
    await untilControlled(page);
    await expect(page.getByRole("heading", { name: "Due soon" })).toBeVisible();

    // Signed-in API calls now go through a controlled page.
    const stored = await page.evaluate(async () => {
      await fetch("/api/me");
      await fetch("/api/home");
      const urls: string[] = [];
      for (const name of await caches.keys()) {
        const cache = await caches.open(name);
        urls.push(...(await cache.keys()).map((request) => new URL(request.url).pathname));
      }
      return urls;
    });
    expect(stored.length).toBeGreaterThan(0);
    expect(stored.filter((path) => path.startsWith("/api"))).toEqual([]);
    expect(stored).toContain("/index.html");
    expect(stored.some((path) => path.startsWith("/assets/") && path.endsWith(".js"))).toBe(true);
  });

  test("an API call while offline fails rather than answering from a cache", async ({
    page,
    context,
  }) => {
    await page.goto("/");
    await untilControlled(page);
    await expect(page.getByRole("heading", { name: "Due soon" })).toBeVisible();
    await context.setOffline(true);
    const reached = await page.evaluate(() =>
      fetch("/api/me").then(
        () => true,
        () => false,
      ),
    );
    await context.setOffline(false);
    expect(reached).toBe(false);
  });

  test("the app shell opens offline, keeps its CSP, and Quick Send's page still shows", async ({
    page,
    context,
  }) => {
    await page.goto("/send");
    await untilControlled(page);
    const online = await page.reload();
    expect(online?.headers()["content-security-policy"]).toContain("default-src 'none'");

    await context.setOffline(true);
    const offline = await page.reload();
    await expect(page.getByRole("heading", { name: "Quick Send" })).toBeVisible();
    expect(offline?.headers()["content-security-policy"]).toContain("default-src 'none'");
    await context.setOffline(false);
  });

  test("a new version waits, shows Update available, and Reload moves the page onto it", async ({
    page,
  }) => {
    await page.goto("/");
    await untilControlled(page);
    await expect(page.getByRole("heading", { name: "Due soon" })).toBeVisible();
    const banner = page.getByRole("status").filter({ hasText: "Update available" });
    await expect(banner).toHaveCount(0);

    // A different script address is a new version to the browser; the server serves the same file for it.
    await page.evaluate(() => navigator.serviceWorker.register("/sw.js?next"));
    await expect(banner).toBeVisible();
    // It waits: the page keeps the version it opened with until asked.
    expect(await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL)).not.toContain(
      "?next",
    );
    await page.screenshot({ path: "tmp/update-available-390.png" });

    // The new version's own page registers the new version's script, as a real deploy's would. Without this the
    // reloaded page would register the old address and start a second update.
    await page.addInitScript(() => {
      const container = navigator.serviceWorker;
      const register = container.register.bind(container);
      container.register = (url, options) =>
        register(String(url) === "/sw.js" ? "/sw.js?next" : url, options);
    });

    await Promise.all([
      page.waitForEvent("load"),
      banner.getByRole("button", { name: "Reload" }).click(),
    ]);
    await untilControlled(page);
    expect(await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL)).toContain(
      "?next",
    );
    await expect(page.getByRole("heading", { name: "Due soon" })).toBeVisible();
    await expect(banner).toHaveCount(0);
  });

  test("the icons and manifest are served", async ({ request }) => {
    for (const path of [
      "/manifest.webmanifest",
      "/icons/icon-192.png",
      "/icons/icon-512.png",
      "/icons/maskable-512.png",
      "/icons/apple-touch-icon.png",
      "/sw.js",
    ]) {
      expect((await request.get(path)).status(), path).toBe(200);
    }
  });
});

test.describe("offering to install", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("an iPhone in Safari gets Add to Home Screen steps, first thing on the join page", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      baseURL: "http://localhost:5173",
      viewport: { width: 390, height: 844 },
      userAgent: IPHONE,
      hasTouch: true,
    });
    const page = await context.newPage();
    await page.goto("/signin");
    const card = page.getByRole("region", { name: "Install TishU" });
    await expect(card).toContainText("Add to Home Screen");
    await expect(card).toContainText("sign in from there");
    await expect(card).toContainText("keeps its own sign-in");
    await expect(card.getByRole("button")).toHaveCount(0);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: "tmp/signin-390-iphone.png" });
    await context.close();
  });

  test("Android and laptops get a button, only once Chrome says it can install", async ({
    page,
  }) => {
    await page.goto("/team");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Team");
    await expect(page.getByRole("region", { name: "Install TishU" })).toHaveCount(0);

    await page.evaluate(() => {
      const event = new Event("beforeinstallprompt") as Event & { prompt: () => Promise<void> };
      event.prompt = () => {
        (window as Window & { promptedInstall?: boolean }).promptedInstall = true;
        return Promise.resolve();
      };
      window.dispatchEvent(event);
    });
    const button = page.getByRole("button", { name: "Install", exact: true });
    await expect(button).toBeVisible();
    await button.click();
    expect(
      await page.evaluate(() => (window as Window & { promptedInstall?: boolean }).promptedInstall),
    ).toBe(true);
    await expect(button).toHaveCount(0);
  });
});
