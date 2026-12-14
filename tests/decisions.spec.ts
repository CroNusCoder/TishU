import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

// Step 3.04. The seed has three decisions: one for the whole team, and in Coding Lab an older one that a newer one
// replaced. No design file: the screens are saved at 390 and 1280, light and dark, for the owner's review.

test("an owner reads the log, turns a comment into a decision, corrects it, and finds it in search", async ({
  page,
  request,
  browser,
}) => {
  for (const width of [390, 1280]) {
    for (const scheme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/decisions");
      await expect(page.getByRole("heading", { name: "Decisions", level: 1 })).toBeVisible();
      await expect(page.getByTestId("decision").first()).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: `tmp/decisions-${width}-${scheme}.png`, fullPage: true });
      await page.getByRole("link", { name: "Lab sessions run on Saturdays" }).click();
      await expect(page.getByTestId("decision-replaced")).toContainText(
        "Lab sessions move to Sunday mornings",
      );
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: `tmp/decision-${width}-${scheme}.png`, fullPage: true });
      await page.goto("/decisions/new");
      await expect(page.getByRole("heading", { name: "Record a decision" })).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: `tmp/decision-form-${width}-${scheme}.png`, fullPage: true });
    }
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "light" });

  // The Team screen leads there on phones.
  await page.goto("/team");
  await page.getByRole("link", { name: "Decisions", exact: true }).click();
  await expect(page).toHaveURL(/\/decisions$/);
  const replaced = page
    .getByTestId("decision")
    .filter({ hasText: "Lab sessions run on Saturdays" });
  await expect(replaced).toContainText("Replaced");
  await expect(
    replaced.getByRole("link", { name: "Lab sessions move to Sunday mornings" }),
  ).toBeVisible();

  // A comment on a Coding Lab task becomes a decision.
  const options = await request.get("/api/members/options");
  const { projects } = (await options.json()) as { projects: { id: string; name: string }[] };
  const coding = projects.find((p) => p.name === "Coding Lab")?.id;
  const word = `Kestrel${Date.now()}`;
  const made = await request.post("/api/tasks", {
    headers: { origin: "http://localhost:5173" },
    data: { projectId: coding, title: `Pick the judge for ${word}` },
  });
  const { id } = (await made.json()) as { id: string };
  await page.goto(`/tasks/${id}`);
  await page.getByLabel("Write a comment").fill(`We grade with the **${word}** judge from now on.`);
  await page.getByRole("button", { name: "Send comment" }).click();
  await page.getByRole("link", { name: "Mark your comment as a decision" }).click();
  await expect(page.getByRole("heading", { name: "Record a decision" })).toBeVisible();
  await expect(page.getByLabel("What was decided, in a few words")).toHaveValue(
    `We grade with the ${word} judge from now on.`,
  );
  await expect(page.getByTestId("decision-place")).toContainText(`Pick the judge for ${word}`);
  await page.getByLabel("What was decided, in a few words").fill(`Grade with ${word}`);
  await page.getByLabel("Why (optional)").fill("It runs Python and C++.");
  await page.getByRole("button", { name: "Record decision" }).click();

  await expect(page.getByRole("heading", { name: `Grade with ${word}`, level: 1 })).toBeVisible();
  await expect(page.locator("strong", { hasText: word })).toBeVisible();
  await expect(page.getByText(/It can be corrected until/)).toBeVisible();

  // Corrected inside the 24 hours.
  await page.getByRole("link", { name: "Correct it" }).click();
  await page.getByLabel("What was decided, in a few words").fill(`Grade everything with ${word}`);
  await page.getByRole("button", { name: "Save correction" }).click();
  await expect(
    page.getByRole("heading", { name: `Grade everything with ${word}`, level: 1 }),
  ).toBeVisible();

  // It shows on the task.
  await page.getByRole("link", { name: new RegExp(`Pick the judge for ${word}`) }).click();
  await expect(
    page.getByTestId("decision-item").filter({ hasText: `Grade everything with ${word}` }),
  ).toBeVisible();

  // And in search.
  await page.goto("/search");
  await page.getByLabel("Search everything").fill(word.toLowerCase());
  await expect(page.getByTestId("search-decision")).toContainText(`Grade everything with ${word}`);

  // A member in Coding Lab reads it, with no way to record or change one.
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport: { width: 390, height: 844 },
  });
  const member = await context.newPage();
  await signIn(member, "asha.rao@example.com");
  await member.goto("/decisions");
  await expect(
    member.getByTestId("decision").filter({ hasText: `Grade everything with ${word}` }),
  ).toBeVisible();
  await expect(member.getByRole("link", { name: "Record a decision" })).toHaveCount(0);
  await member.getByRole("link", { name: `Grade everything with ${word}` }).click();
  await expect(member.getByRole("link", { name: "Correct it" })).toHaveCount(0);
  await expect(member.getByRole("link", { name: "Replace with a newer decision" })).toHaveCount(0);
  await context.close();
});
