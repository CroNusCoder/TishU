import { type APIRequestContext, type Browser, expect, type Page, test } from "@playwright/test";

// Step 5.11: the public template gallery. No design file, so the gallery screens are saved at 390 and 1280, light and
// dark, from the seeded sample team (the no-design rule) and wait for the owner's approval. Locally OPERATOR_EMAILS is
// operator@tishu.local, and the stand-in for Google signs in as any address.

const ORIGIN = { origin: "http://localhost:5173" };
const OPERATOR = "operator@tishu.local";

async function signedOut(browser: Browser, width = 390) {
  return browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport: { width, height: 900 },
  });
}

async function signInAsOperator(page: Page) {
  await page.goto("/operator");
  await page.getByRole("link", { name: "Sign in with Google" }).click();
  await page.getByLabel("Email", { exact: true }).fill(OPERATOR);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL((url) => url.pathname === "/operator");
  await expect(page.getByText(`Signed in as ${OPERATOR}`)).toBeVisible();
}

async function templateId(request: APIRequestContext, title: string) {
  const res = await request.get("/api/templates");
  const { templates } = (await res.json()) as { templates: { id: string; title: string }[] };
  const found = templates.find((t) => t.title === title);
  if (!found) throw new Error(`${title} isn't in the seed`);
  return found.id;
}

/** Sends a seeded template as the owner, then approves it as an operator. Returns its public id. */
async function approvedListing(browser: Browser, request: APIRequestContext, summary: string) {
  const res = await request.post("/api/gallery", {
    headers: ORIGIN,
    data: {
      templateId: await templateId(request, "New lab content pack"),
      category: "onboarding",
      summary,
    },
  });
  expect(res.status()).toBe(201);
  const { submission } = (await res.json()) as { submission: { id: string; publicId: string } };
  const context = await signedOut(browser);
  const page = await context.newPage();
  await signInAsOperator(page);
  const approve = await page.request.post(`/api/operator/gallery/${submission.id}/approve`, {
    headers: ORIGIN,
    data: { reason: "Looks fine" },
  });
  expect(approve.status()).toBe(200);
  await context.close();
  return submission.publicId;
}

test("an owner shares a template, an operator approves it, and another visitor finds and uses it", async ({
  page,
  browser,
}) => {
  const summary = `A weekly report from each intern ${Date.now()}`;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/templates");
  await page.getByRole("button", { name: /Weekly intern report/ }).click();
  await page.getByRole("button", { name: "Share to the public gallery" }).click();
  const share = page.getByRole("region", { name: "Share to the public gallery" });
  await share.getByLabel("Category").selectOption({ label: "Operations" });
  await share.getByLabel(/What it/).fill(summary);
  await share.getByRole("button", { name: "Preview the public copy" }).click();
  const preview = page.getByTestId("gallery-preview");
  await expect(preview).toBeVisible();
  // People's names are taken out of the public copy.
  await expect(preview).toContainText("Same for [person]");
  await expect(preview).not.toContainText("Bilal");
  await expect(preview).not.toContainText("Chitra");
  await share.getByRole("button", { name: "Send for review" }).click();
  await expect(page.getByText(/Sent for review/)).toBeVisible();
  await expect(
    page.getByTestId("gallery-submission").filter({ hasText: "Waiting for review" }).first(),
  ).toBeVisible();

  // Nothing is listed before an operator approves it.
  const outside = await signedOut(browser);
  const visitor = await outside.newPage();
  await visitor.goto("/gallery");
  await expect(visitor.getByRole("heading", { level: 1, name: "Template gallery" })).toBeVisible();
  await expect(visitor.getByText(summary)).toHaveCount(0);

  const console = await signedOut(browser);
  const operator = await console.newPage();
  await signInAsOperator(operator);
  await operator.getByRole("tab", { name: "Gallery" }).click();
  const item = operator.getByTestId("operator-gallery-item").filter({ hasText: summary });
  await item.getByLabel("Reason, for the log").fill("Useful for small teams");
  await item.getByRole("button", { name: "Approve" }).click();
  await expect(item.getByRole("status")).toHaveText("Done.");
  await console.close();

  await visitor.goto("/gallery?category=operations");
  const listing = visitor.getByTestId("gallery-item").filter({ hasText: summary });
  await expect(listing).toBeVisible();
  await listing.click();
  await expect(visitor.getByTestId("gallery-step").first()).toBeVisible();
  await expect(visitor.locator('meta[name="robots"]')).toHaveCount(0);
  const signInLink = visitor.getByRole("link", { name: "Sign in to use this template" });
  const publicPath = new URL(visitor.url()).pathname;
  await expect(signInLink).toHaveAttribute(
    "href",
    `/signin?returnTo=${encodeURIComponent(publicPath)}`,
  );
  visitor.once("dialog", (dialog) => void dialog.accept());
  await visitor.getByRole("button", { name: "Report this template" }).click();
  await expect(visitor.getByText("Thanks. We'll take a look.")).toBeVisible();
  await outside.close();

  // Signed in as an owner, "Use this template" copies it into the team and opens it to edit.
  await page.goto(publicPath);
  await page.getByRole("button", { name: "Use this template" }).click();
  await page.waitForURL(/\/templates\/[^/]+\/edit$/);
});

for (const width of [390, 1280]) {
  for (const scheme of ["light", "dark"] as const) {
    test(`the gallery screens at ${width} ${scheme}`, async ({ page, browser, request }) => {
      const publicId = await approvedListing(
        browser,
        request,
        "Everything a new lab needs in its first week: topics, problems and a review.",
      );

      const outside = await signedOut(browser, width);
      const view = await outside.newPage();
      await view.emulateMedia({ colorScheme: scheme });
      await view.goto("/gallery?category=onboarding");
      await expect(view.getByTestId("gallery-item").first()).toBeVisible();
      await view.evaluate(() => document.fonts.ready);
      await view.screenshot({ path: `tmp/gallery-index-${width}-${scheme}.png`, fullPage: true });

      await view.goto(`/gallery/${publicId}`);
      await expect(view.getByTestId("gallery-step").first()).toBeVisible();
      for (const target of await view.getByRole("button").all()) {
        if (await target.isVisible()) {
          expect((await target.boundingBox())?.height).toBeGreaterThanOrEqual(44);
        }
      }
      await view.evaluate(() => document.fonts.ready);
      await view.screenshot({
        path: `tmp/gallery-template-${width}-${scheme}.png`,
        fullPage: true,
      });
      await outside.close();

      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/templates");
      await page.getByRole("button", { name: /New lab content pack/ }).click();
      await page.getByRole("button", { name: "Share to the public gallery" }).click();
      const share = page.getByRole("region", { name: "Share to the public gallery" });
      await share.getByRole("button", { name: "Preview the public copy" }).click();
      await expect(page.getByTestId("gallery-preview")).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await share.screenshot({ path: `tmp/gallery-share-${width}-${scheme}.png` });
    });
  }
}
