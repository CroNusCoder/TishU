import { type APIRequestContext, type Browser, expect, test } from "@playwright/test";
import { e2eEmail, signIn } from "./helpers";

// Step 2.12. No design file, so the Wrap up card, the handover note and the wizard are saved at 390 and 1280,
// light and dark, from the seeded sample team (the no-design rule).

const ORIGIN = { origin: "http://localhost:5173" };

// The leaver works in a project of their own, so their tasks never show up in other specs' views of the seed
// (the map counts Coding Lab's tasks and Asha's open work).
const madeProjects: string[] = [];
test.afterEach(async ({ request }) => {
  for (const id of madeProjects.splice(0)) {
    const archived = await request.post(`/api/projects/${id}/archive`, {
      headers: ORIGIN,
      data: {},
    });
    expect(archived.ok()).toBe(true);
  }
});

/** Someone leaving in 3 days with two open tasks, signed in on their own browser. */
async function leaver(browser: Browser, request: APIRequestContext) {
  const made = await request.post("/api/projects", {
    headers: ORIGIN,
    data: { name: `Handover desk ${Date.now()}`, status: "active" },
  });
  expect(made.status()).toBe(201);
  const { id: projectId } = (await made.json()) as { id: string };
  madeProjects.push(projectId);
  const endsOn = new Date(Date.now() + 5.5 * 3_600_000 + 3 * 86_400_000).toISOString().slice(0, 10);
  const name = `Leaving ${Date.now()}`;
  const created = await request.post("/api/members", {
    headers: ORIGIN,
    data: { name, email: e2eEmail(), role: "member", projectIds: [projectId], endsOn },
  });
  expect(created.status()).toBe(201);
  const { member } = (await created.json()) as { member: { id: string; email: string } };
  for (const title of ["Finish the onboarding checklist", "Record the walkthrough video"]) {
    const task = await request.post("/api/tasks", {
      headers: ORIGIN,
      data: { projectId, title, assigneeId: member.id },
    });
    expect(task.status()).toBe(201);
  }
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  await signIn(page, member.email);
  await page.getByRole("heading", { name: "Due soon" }).waitFor();
  return { id: member.id, name, page, context };
}

test("the person leaving writes a note, and the owner hands their work on and ends them", async ({
  browser,
  request,
  page,
}) => {
  const person = await leaver(browser, request);
  const card = person.page.getByTestId("wrap-up");
  await expect(card).toContainText("Wrap up before you leave");
  await expect(card).toContainText("Finish the onboarding checklist");
  await card.getByRole("link", { name: "Write handover note" }).click();
  await person.page
    .getByLabel("Handover note")
    .fill("The **video script** is in the shared drive.");
  await person.page.getByRole("button", { name: "Save note" }).click();
  await expect(person.page.getByText("video script")).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/admin");
  await page.goto(`/admin/handover/${person.id}?action=end`);
  await expect(page.getByRole("heading", { name: `End ${person.name}` })).toBeVisible();
  await expect(page.getByText("video script")).toBeVisible();
  await page.getByLabel("Who takes everything").selectOption({ index: 1 });
  await page.getByRole("button", { name: "End now" }).click();
  const done = page.getByTestId("handover-done");
  await expect(done).toContainText(`${person.name} has left the team`);
  await expect(done).toContainText("2 pieces of work handed on");
  await done.getByRole("link", { name: "Issue certificate" }).click();
  await expect(page).toHaveURL(/\/certificates\/new\?member=/);

  // Ended, they're signed out.
  await person.page.goto("/tasks");
  await expect(person.page).toHaveURL(/\/signin(\?.*)?$/);
  await person.context.close();
});

test("one by one, anything left for now stays with them", async ({ browser, request, page }) => {
  const person = await leaver(browser, request);
  await page.goto(`/admin/handover/${person.id}?action=revoke`);
  await page.getByRole("button", { name: "One by one" }).click();
  await expect(page.getByTestId("handover-item")).toHaveCount(2);
  await page.getByLabel("Who takes Finish the onboarding checklist").selectOption({ index: 1 });
  await page.getByRole("button", { name: "Revoke access" }).click();
  const done = page.getByTestId("handover-done");
  await expect(done).toContainText("1 piece of work handed on");
  await expect(done).toContainText("1 piece stays with them until their end date");
  await person.context.close();
});

for (const width of [390, 1280]) {
  for (const scheme of ["light", "dark"] as const) {
    test(`the handover screens at ${width} ${scheme}`, async ({ browser, request, page }) => {
      const person = await leaver(browser, request);
      await person.page.setViewportSize({ width, height: 900 });
      await person.page.emulateMedia({ colorScheme: scheme });
      await expect(person.page.getByTestId("wrap-up")).toBeVisible();
      await person.page.evaluate(() => document.fonts.ready);
      await person.page.screenshot({
        path: `tmp/handover-wrapup-${width}-${scheme}.png`,
        fullPage: true,
      });
      await person.page.goto(`/handover/${person.id}`);
      await expect(person.page.getByLabel("Handover note")).toBeVisible();
      await person.page.screenshot({
        path: `tmp/handover-note-${width}-${scheme}.png`,
        fullPage: true,
      });

      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto(`/admin/handover/${person.id}?action=end`);
      await page.getByRole("button", { name: "One by one" }).click();
      await expect(page.getByTestId("handover-item")).toHaveCount(2);
      for (const control of await page.locator("main button, main select, main a").all()) {
        if (await control.isVisible()) {
          expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(44);
        }
      }
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: `tmp/handover-wizard-${width}-${scheme}.png`, fullPage: true });
      await person.context.close();
    });
  }
}
