import { type APIRequestContext, type Browser, expect, test } from "@playwright/test";

// Step 5.10. No design file, so the share screens are saved at 390 and 1280, light and dark, from the seeded
// sample team (the no-design rule) and wait for the owner's approval.

const ORIGIN = { origin: "http://localhost:5173" };

type Node = { id: string; name: string; children: Node[] };

async function projectId(request: APIRequestContext, name: string) {
  const res = await request.get("/api/projects/tree");
  const { roots } = (await res.json()) as { roots: Node[] };
  const find = (nodes: Node[]): Node | undefined =>
    nodes.reduce<Node | undefined>(
      (hit, n) => hit ?? (n.name === name ? n : find(n.children)),
      undefined,
    );
  const node = find(roots);
  if (!node) throw new Error(`${name} isn't in the seed`);
  return node.id;
}

async function makeLink(
  request: APIRequestContext,
  options: { passcode?: string; showNames?: boolean } = {},
) {
  const res = await request.post("/api/share-links", {
    headers: ORIGIN,
    data: {
      projectId: await projectId(request, "Labs"),
      label: "Investor update",
      passcode: options.passcode ?? null,
      showNames: options.showNames ?? false,
    },
  });
  expect(res.status()).toBe(201);
  return (await res.json()) as { link: { id: string }; token: string };
}

async function signedOut(browser: Browser, width = 390) {
  return browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport: { width, height: 900 },
  });
}

test("an admin makes a link on the team page, an outsider opens it, then it is revoked", async ({
  page,
  browser,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/team");
  const section = page.getByTestId("share-links");
  await section.getByLabel("Branch to share").selectOption({ label: "Labs" });
  await section.getByLabel(/Who it/).fill("Advisor");
  await section.getByRole("button", { name: "Make a share link" }).click();
  const url = await section.getByLabel("Share link").inputValue();
  expect(url).toMatch(/\/s\/[A-Za-z0-9_-]{43}$/);

  const outside = await signedOut(browser);
  const view = await outside.newPage();
  const res = await view.goto(url);
  expect(res?.status()).toBe(200);
  await expect(view.getByRole("heading", { level: 1, name: "Labs" })).toBeVisible();
  await expect(view.getByText("Coding Lab")).toBeVisible();
  await expect(view.getByText("Made with TishU")).toBeVisible();
  await expect(view.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
  expect(await outside.cookies()).toEqual([]);

  await section.getByRole("button", { name: "Done" }).click();
  const row = section.getByTestId("share-link-row").filter({ hasText: "Advisor" });
  await expect(row).toContainText("1 view");
  page.once("dialog", (dialog) => void dialog.accept());
  await row.getByRole("button", { name: "Revoke" }).click();
  await expect(row).toHaveCount(0);

  await view.reload();
  await expect(view.getByRole("heading", { name: "This link doesn't work" })).toBeVisible();
  await outside.close();
});

test("a passcode link asks for the passcode and refuses a wrong one", async ({
  browser,
  request,
}) => {
  const { token } = await makeLink(request, { passcode: "4321" });
  const outside = await signedOut(browser);
  const view = await outside.newPage();
  await view.goto(`/s/${token}`);
  await expect(view.getByRole("heading", { name: "Enter the passcode" })).toBeVisible();
  await view.getByLabel("Passcode").fill("1111");
  await view.getByRole("button", { name: "Open" }).click();
  await expect(view.getByRole("alert")).toBeVisible();
  await view.getByLabel("Passcode").fill("4321");
  await view.getByRole("button", { name: "Open" }).click();
  await expect(view.getByRole("heading", { level: 1, name: "Labs" })).toBeVisible();
  await outside.close();
});

for (const width of [390, 1280]) {
  for (const scheme of ["light", "dark"] as const) {
    test(`the share screens at ${width} ${scheme}`, async ({ page, browser, request }) => {
      const { token } = await makeLink(request, { showNames: true });
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/team");
      await expect(page.getByTestId("share-link-row").first()).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await page
        .getByTestId("share-links")
        .screenshot({ path: `tmp/share-links-settings-${width}-${scheme}.png` });

      const outside = await signedOut(browser, width);
      const view = await outside.newPage();
      await view.emulateMedia({ colorScheme: scheme });
      await view.goto(`/s/${token}`);
      await expect(view.getByRole("heading", { level: 1, name: "Labs" })).toBeVisible();
      for (const button of await view.getByRole("button").all()) {
        if (await button.isVisible()) {
          expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44);
        }
      }
      await view.evaluate(() => document.fonts.ready);
      await view.screenshot({ path: `tmp/share-page-${width}-${scheme}.png`, fullPage: true });
      await outside.close();
    });
  }
}
