import { type APIRequestContext, type Browser, expect, test } from "@playwright/test";
import { signIn } from "./helpers";

// Step 2.11. No design file, so the screens are saved at 390 and 1280, light and dark, from the seeded sample team
// (the no-design rule), and the certificate and the letter are also saved as they print.

const ORIGIN = { origin: "http://localhost:5173" };
const ASHA_EMAIL = "asha.rao@example.com";

async function ashaId(request: APIRequestContext) {
  const res = await request.get("/api/members");
  const { members } = (await res.json()) as { members: { id: string; name: string }[] };
  const asha = members.find((m) => m.name === "Asha Rao");
  if (!asha) throw new Error("Asha Rao isn't in the seed");
  return asha.id;
}

async function issue(request: APIRequestContext, kind: "certificate" | "letter") {
  const memberId = await ashaId(request);
  const facts = await request.get(`/api/certificates/facts?memberId=${memberId}`);
  expect(facts.status()).toBe(200);
  const { fromDay, toDay, candidates } = (await facts.json()) as {
    fromDay: string;
    toDay: string;
    candidates: { taskId: string }[];
  };
  const res = await request.post("/api/certificates", {
    headers: ORIGIN,
    data: {
      memberId,
      kind,
      roleTitle: "Programming intern",
      fromDay,
      toDay,
      summaryMd: "Wrote **three** problem sets for the coding lab.",
      taskIds: candidates.slice(0, 2).map((c) => c.taskId),
    },
  });
  expect(res.status()).toBe(201);
  return (await res.json()) as { id: string; publicId: string };
}

async function signedOut(browser: Browser) {
  return browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport: { width: 390, height: 844 },
  });
}

test.describe("issuing", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("an admin previews a certificate from approved work, then issues it", async ({ page }) => {
    await page.goto("/team");
    await page.getByRole("link", { name: "Issue a certificate" }).click();
    await expect(page.getByRole("heading", { name: "Issue a certificate" })).toBeVisible();

    await page.getByLabel("Person").selectOption({ label: "Asha Rao" });
    await page.getByLabel("Role").fill("Programming intern");
    const facts = page.getByTestId("certificate-facts");
    await expect(facts).toContainText(/\d+ tasks? approved/);
    await page.getByRole("checkbox", { name: "Write the loops problem set" }).check();
    await page.getByLabel("Summary").fill("Wrote problem sets that the lab still uses.");
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: "tmp/certificates-issue-390-light.png", fullPage: true });

    await page.getByRole("button", { name: "Preview" }).click();
    const sheet = page.getByTestId("certificate-sheet");
    await expect(sheet).toContainText("Asha Rao");
    await expect(sheet).toContainText("Programming intern");
    await expect(sheet).toContainText("Write the loops problem set");
    await expect(sheet).toContainText("QR on issue");

    await page.getByRole("button", { name: "Issue certificate" }).click();
    await expect(page).toHaveURL(/\/certificates\/[0-9A-Z]{26}$/);
    await expect(page.getByTestId("certificate-status")).toHaveText("Valid");
    await expect(page.getByTestId("verify-qr")).toBeVisible();
    await expect(page.getByTestId("certificate-sheet")).toContainText("/verify/");

    await page.goto("/certificates");
    await expect(
      page.getByTestId("certificate-row").filter({ hasText: "Asha Rao" }).first(),
    ).toBeVisible();
  });
});

for (const width of [390, 1280]) {
  for (const scheme of ["light", "dark"] as const) {
    test(`the certificate screens at ${width} ${scheme}`, async ({ page, request }) => {
      const { id } = await issue(request, "certificate");
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: scheme });

      await page.goto("/certificates");
      await expect(page.getByRole("heading", { name: "Your portfolio" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Certificate wording" })).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({
        path: `tmp/certificates-list-${width}-${scheme}.png`,
        fullPage: true,
      });

      await page.goto(`/certificates/${id}`);
      await expect(page.getByTestId("verify-qr")).toBeVisible();
      for (const button of await page.getByRole("button").all()) {
        if (await button.isVisible()) {
          expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44);
        }
      }
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({
        path: `tmp/certificates-view-${width}-${scheme}.png`,
        fullPage: true,
      });
    });
  }
}

for (const kind of ["certificate", "letter"] as const) {
  test(`a ${kind} prints on one A4 page without the app around it`, async ({ page, request }) => {
    const { id } = await issue(request, kind);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/certificates/${id}`);
    await expect(page.getByTestId("verify-qr")).toBeVisible();
    await page.emulateMedia({ media: "print", colorScheme: "dark" });
    await expect(page.getByRole("navigation", { name: "Main" }).first()).toBeHidden();
    await expect(page.getByRole("button", { name: "Print or save as PDF" })).toBeHidden();
    const sheet = page.getByTestId("certificate-sheet");
    // The paper stays white in dark mode.
    expect(await sheet.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(
      "rgb(255, 255, 255)",
    );
    await page.evaluate(() => document.fonts.ready);
    await sheet.screenshot({ path: `tmp/certificates-print-${kind}.png` });
    const pdf = await page.pdf({ format: "A4", preferCSSPageSize: true });
    const pages = pdf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? [];
    expect(pages).toHaveLength(1);
  });
}

test("anyone can check a certificate, and sees when it is revoked", async ({
  browser,
  request,
}) => {
  const { id, publicId } = await issue(request, "certificate");
  const context = await signedOut(browser);
  const page = await context.newPage();

  await page.goto(`/verify/${publicId}`);
  const result = page.getByTestId("verify-result");
  await expect(result).toContainText("Valid");
  await expect(result).toContainText("Asha Rao");
  await expect(result).toContainText("Programming intern");
  await expect(result).not.toContainText("@");
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex");
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "tmp/certificates-verify-390-light.png", fullPage: true });

  const revoked = await request.post(`/api/certificates/${id}/revoke`, {
    headers: ORIGIN,
    data: {},
  });
  expect(revoked.status()).toBe(200);
  await page.reload();
  await expect(result).toContainText("Revoked");

  await page.goto("/verify/AAAAAAAAAAAAAAAAAAAAAA");
  await expect(result).toContainText("couldn't find");
  await context.close();
});

test("a member turns their portfolio on and off", async ({ browser, request }) => {
  await issue(request, "certificate");
  const handle = `asha-${Date.now().toString(36)}`;

  const own = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport: { width: 390, height: 844 },
  });
  const page = await own.newPage();
  await signIn(page, ASHA_EMAIL);
  await page.goto("/team");
  await page.getByRole("link", { name: "Certificates and portfolio" }).click();
  await expect(page.getByTestId("certificate-row").first()).toBeVisible();
  // Members can't issue.
  await expect(page.getByRole("link", { name: "Issue", exact: true })).toHaveCount(0);

  await page.getByLabel("Public page on").check();
  await page.getByLabel("Address").fill(handle);
  await page.getByRole("button", { name: "Save portfolio" }).click();
  await expect(page.getByRole("link", { name: "Open page" })).toBeVisible();

  const visitor = await signedOut(browser);
  const view = await visitor.newPage();
  await view.goto(`/p/${handle}`);
  await expect(view.getByRole("heading", { name: "Asha Rao" })).toBeVisible();
  await expect(view.getByTestId("portfolio-item").first()).toContainText("Programming intern");
  await expect(view.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex");
  await view.evaluate(() => document.fonts.ready);
  await view.screenshot({ path: "tmp/certificates-portfolio-390-light.png", fullPage: true });

  await page.getByLabel("Public page on").uncheck();
  await page.getByRole("button", { name: "Save portfolio" }).click();
  await expect(page.getByRole("link", { name: "Open page" })).toHaveCount(0);
  await view.reload();
  await expect(view.getByRole("heading", { name: "Page not found" })).toBeVisible();

  await visitor.close();
  await own.close();
});
