import { type APIRequestContext, type Browser, expect, test } from "@playwright/test";
import { chooseGoogleAccount, e2eEmail } from "./helpers";

// Step 5.12: hiring with trial tasks. No design file, so the three screens (Hiring, the public form, the trial page)
// are saved at 390 and 1280, light and dark, from the seeded sample team (the no-design rule) and wait for the owner's
// approval. The stand-in for Google signs in as any address, so "another account" is a fresh address.

const ORIGIN = { origin: "http://localhost:5173" };

async function signedOut(browser: Browser, width = 390) {
  return browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport: { width, height: 900 },
  });
}

/** An open opening with a trial task from a seeded template, as the owner. Returns its ids. */
async function newOpening(request: APIRequestContext, title: string) {
  const templates = (await (await request.get("/api/templates")).json()) as {
    templates: { id: string; title: string }[];
  };
  const template = templates.templates.find((t) => t.title === "New lab content pack");
  const options = (await (await request.get("/api/members/options")).json()) as {
    projects: { id: string }[];
  };
  const res = await request.post("/api/hiring/openings", {
    headers: ORIGIN,
    data: {
      title,
      descriptionMd: "Help us write problem sets for school labs. **Part time**, remote.",
      questions: ["Why this role?", "A link to something you made"],
      trialTemplateId: template?.id ?? null,
      projectId: options.projects[0]?.id ?? null,
    },
  });
  expect(res.status()).toBe(201);
  return ((await res.json()) as { opening: { id: string; publicId: string } }).opening;
}

async function apply(browser: Browser, publicId: string, email: string, width = 390) {
  const context = await signedOut(browser, width);
  const page = await context.newPage();
  await page.goto(`/jobs/${publicId}`);
  await page.getByLabel("Full name").fill("Ada Applicant");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Why this role?").fill("I teach and I write.");
  await page.getByLabel("A link to something you made").fill("https://example.com/ada");
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Send application" }).click();
  await expect(page.getByTestId("applied")).toBeVisible();
  return { context, page };
}

test("someone applies, does the trial task, and is accepted into the team", async ({
  page,
  browser,
  request,
}) => {
  const title = `Content writer ${Date.now()}`;
  const opening = await newOpening(request, title);
  const email = e2eEmail();
  const applicant = await apply(browser, opening.publicId, email);

  // The owner sends the trial from Hiring.
  await page.goto("/admin/hiring");
  await page.getByRole("button", { name: new RegExp(title) }).click();
  const card = page.getByTestId("applicant").filter({ hasText: email });
  await card.getByRole("button", { name: "Send trial" }).click();
  await expect(card).toContainText("On trial");

  // The applicant signs in from the trial page and sees one task, its guide, and nothing of the team.
  const trialPage = applicant.page;
  await trialPage.goto("/trial");
  await trialPage.getByRole("link", { name: "Sign in" }).click();
  await chooseGoogleAccount(trialPage, email);
  await trialPage.waitForURL((url) => url.pathname === "/trial");
  await expect(trialPage.getByTestId("trial")).toHaveCount(1);
  expect((await trialPage.request.get("/api/me")).status()).toBe(401);
  await trialPage.getByLabel("Note").fill("Three problems, with answers.");
  await trialPage.getByRole("button", { name: "Hand in" }).click();
  await expect(trialPage.getByText("Handed in. Waiting for their review.")).toBeVisible();

  // The owner reviews it on the usual screen, marked as from an applicant, and accepts them.
  await page.reload();
  await page.getByRole("button", { name: new RegExp(title) }).click();
  await card.getByRole("link", { name: /Trial task/ }).click();
  await expect(page.getByTestId("review-round").first()).toContainText("Applicant");
  await page.goBack();
  await page.getByRole("button", { name: new RegExp(title) }).click();
  await card.getByRole("button", { name: "Accept" }).click();
  await card.getByRole("button", { name: "Accept as member" }).click();
  await expect(card).toContainText("Accepted");
  await applicant.context.close();
});

for (const width of [390, 1280]) {
  for (const scheme of ["light", "dark"] as const) {
    test(`the hiring screens at ${width} ${scheme}`, async ({ page, browser, request }) => {
      const title = `Lab assistant ${width} ${scheme} ${Date.now()}`;
      const opening = await newOpening(request, title);
      const email = e2eEmail();

      const outside = await signedOut(browser, width);
      const view = await outside.newPage();
      await view.emulateMedia({ colorScheme: scheme });
      await view.goto(`/jobs/${opening.publicId}`);
      await expect(view.getByRole("button", { name: "Send application" })).toBeVisible();
      for (const target of await view.getByRole("button").all()) {
        if (await target.isVisible()) {
          expect((await target.boundingBox())?.height).toBeGreaterThanOrEqual(44);
        }
      }
      await view.evaluate(() => document.fonts.ready);
      await view.screenshot({ path: `tmp/hiring-job-${width}-${scheme}.png`, fullPage: true });
      await outside.close();

      const applicant = await apply(browser, opening.publicId, email, width);
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/admin/hiring");
      await page.getByRole("button", { name: new RegExp(title) }).click();
      const card = page.getByTestId("applicant").filter({ hasText: email });
      await card.getByRole("button", { name: "Send trial" }).click();
      await expect(card).toContainText("On trial");
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: `tmp/hiring-admin-${width}-${scheme}.png`, fullPage: true });

      const trialPage = applicant.page;
      await trialPage.emulateMedia({ colorScheme: scheme });
      await trialPage.goto("/signin?returnTo=%2Ftrial");
      await chooseGoogleAccount(trialPage, email);
      await trialPage.waitForURL((url) => url.pathname === "/trial");
      await expect(trialPage.getByTestId("trial")).toBeVisible();
      await trialPage.evaluate(() => document.fonts.ready);
      await trialPage.screenshot({
        path: `tmp/hiring-trial-${width}-${scheme}.png`,
        fullPage: true,
      });
      await applicant.context.close();
    });
  }
}
