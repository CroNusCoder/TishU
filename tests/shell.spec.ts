import { expect, test } from "@playwright/test";

const shot = (name: string) => ({ path: `tmp/shell-${name}.png` });

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("shows bottom tabs and no sidebar, and every tab opens", async ({ page }) => {
    await page.goto("/");
    const tabs = page.getByRole("navigation", { name: "Main" });
    await expect(tabs).toHaveCount(1);
    await expect(tabs.getByRole("link")).toHaveText(["Home", "Tasks", "Library", "Team"]);
    await tabs.getByRole("link", { name: "Tasks" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Tasks");
    await expect(tabs.getByRole("link", { name: "Tasks" })).toHaveAttribute("aria-current", "page");
    await tabs.getByRole("link", { name: "Library" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Library");
    // Prompts live inside Library, so the Library tab stays lit there.
    await page.getByRole("link", { name: /Prompts/ }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Prompts");
    await expect(page).toHaveURL(/\/prompts$/);
    await page.goto("/team");
    await expect(tabs.getByRole("link", { name: "Team" })).toHaveAttribute("aria-current", "page");
  });

  test("touch targets are at least 44px tall and the page does not scroll sideways", async ({
    page,
  }) => {
    await page.goto("/team");
    for (const target of await page.getByRole("radio").all()) {
      expect((await target.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    }
    for (const target of await page.getByRole("link").all()) {
      expect((await target.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    }
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(overflow).toBe(false);
  });
});

test.describe("laptop", () => {
  test.use({ viewport: { width: 1280, height: 860 } });

  test("shows the sidebar and no bottom tabs", async ({ page }) => {
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "Main" });
    await expect(nav).toHaveCount(1);
    await expect(nav.getByRole("link")).toHaveText([
      "Home",
      "Map",
      "Tasks",
      "Check-ins",
      "Library",
      "Team",
    ]);
    await expect(page.getByRole("navigation", { name: "Admin" }).getByRole("link")).toHaveText([
      "Members",
      "Projects",
    ]);
  });

  test("Library opens prompts and templates and stays lit inside them", async ({ page }) => {
    await page.goto("/library");
    const nav = page.getByRole("navigation", { name: "Main" });
    await expect(nav.getByRole("link", { name: "Library" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await page.getByRole("link", { name: /Templates/ }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Templates");
    await expect(nav.getByRole("link", { name: "Library" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await nav.getByRole("link", { name: "Check-ins" }).click();
    await expect(page).toHaveURL(/\/checkin$/);
  });
});

test("the sidebar starts at exactly 768px", async ({ page }) => {
  await page.setViewportSize({ width: 767, height: 800 });
  await page.goto("/");
  // Check-ins is only in the sidebar, so it shows exactly when the sidebar does.
  const checkins = page.getByRole("link", { name: "Check-ins" });
  await expect(page.getByRole("link", { name: "Library" })).toBeVisible();
  await expect(checkins).toBeHidden();
  await page.setViewportSize({ width: 768, height: 800 });
  await expect(checkins).toBeVisible();
});

test("/signin and /admin have routes; /signin has no navigation", async ({ page, browser }) => {
  const signedOut = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
  });
  const signinPage = await signedOut.newPage();
  await signinPage.goto("/signin");
  await expect(signinPage.getByRole("heading", { level: 1 })).toHaveText("Join your team");
  await expect(signinPage.getByRole("navigation")).toHaveCount(0);
  await signedOut.close();

  // Signed in already: the sign-in screen sends them into the app, which for an owner opens on the map.
  await page.goto("/signin");
  await expect(page).toHaveURL(/localhost:5173\/map$/);
  await page.goto("/admin");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Members");
});

test.describe("theme", () => {
  const theme = (page: import("@playwright/test").Page) =>
    page.evaluate(() => document.documentElement.getAttribute("data-theme"));
  const background = (page: import("@playwright/test").Page) =>
    page.evaluate(() => getComputedStyle(document.body).backgroundColor);

  test("the switch applies straight away and survives a reload", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/team");
    await page.getByRole("radio", { name: "Dark" }).click();
    expect(await theme(page)).toBe("dark");
    expect(await background(page)).toBe("rgb(25, 25, 25)");
    await page.reload();
    expect(await theme(page)).toBe("dark");
    await expect(page.getByRole("radio", { name: "Dark" })).toHaveAttribute("aria-checked", "true");
    await page.getByRole("radio", { name: "Light" }).click();
    expect(await background(page)).toBe("rgb(251, 251, 250)");
  });

  test("System follows the device, including when it changes", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto("/team");
    await expect(page.getByRole("radio", { name: "System" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(await theme(page)).toBe("dark");
    await page.emulateMedia({ colorScheme: "light" });
    await expect.poll(() => theme(page)).toBe("light");
  });
});

test("screenshots at 390 and 1280, light and dark", async ({ page }) => {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    for (const [label, width, height] of [
      ["390", 390, 844],
      ["1280", 1280, 860],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.goto("/team");
      await page.getByRole("radio", { name: "System" }).waitFor();
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot(shot(`${label}-${colorScheme}`));
    }
  }
});
