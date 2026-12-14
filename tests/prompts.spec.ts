import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 } });

test("add a prompt, fill it in, edit, restore, and assign it as a task", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const title = `Mock interview ${Date.now()}`;

  await page.goto("/prompts");
  await page.getByRole("link", { name: "New" }).click();
  // The list's "Sort by" box is also named after its choice, "Title", so wait for the form.
  await expect(page).toHaveURL(/\/prompts\/new$/);
  await page.getByLabel("Title", { exact: true }).fill(title);
  await page.getByLabel("Tag (optional)").fill("Language Lab");
  await page
    .getByRole("textbox", { name: "Prompt", exact: true })
    .fill("Act as an HR interviewer for a {role} on {topic} and {role}.");
  await expect(page.getByText("Blanks to fill in: role, topic")).toBeVisible();
  await page.getByRole("button", { name: "Add prompt" }).click();

  // Detail: variables highlighted, one version.
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await expect(page.getByTestId("prompt-version")).toHaveCount(1);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "tmp/promptdetail-390-light.png" });

  // Fill in: a live preview, an input per variable, and repeated variables once.
  await page.getByRole("link", { name: "Fill in & copy" }).click();
  await expect(page.getByRole("textbox")).toHaveCount(2);
  await page.getByLabel(/^Role/).fill("fresher");
  await expect(page.getByTestId("filled")).toHaveCount(2);
  await page.getByLabel(/^Topic/).fill("teamwork");
  await expect(page.getByTestId("prompt-preview")).toHaveText(
    "Act as an HR interviewer for a fresher on teamwork and fresher.",
  );
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "tmp/promptfill-390-light.png" });
  await page.getByRole("button", { name: "Copy full prompt" }).click();
  await expect(page.getByRole("button", { name: "Copied full prompt" })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "Act as an HR interviewer for a fresher on teamwork and fresher.",
  );

  // The answers come back next time.
  await page.reload();
  await expect(page.getByLabel(/^Role/)).toHaveValue("fresher");

  // Edit makes a version, restore brings the old text back.
  await page.getByRole("link", { name: title }).click();
  await page.getByRole("link", { name: "Edit" }).click();
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("Plain text now.");
  await page.getByLabel("What changed? (optional)").fill("Removed the blanks");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByTestId("prompt-body")).toHaveText("Plain text now.");
  await expect(page.getByTestId("prompt-version")).toHaveCount(2);
  await expect(page.getByTestId("prompt-version").first()).toContainText("Removed the blanks");

  await page.getByRole("button", { name: "Restore v1" }).click();
  await expect(page.getByTestId("prompt-version")).toHaveCount(3);
  await expect(page.getByTestId("prompt-version").first()).toContainText("Restored v1");
  await expect(page.getByTestId("prompt-body")).toContainText("Act as an HR interviewer");

  // Assign as task carries the prompt into the form.
  await page.getByRole("link", { name: "Assign as task" }).click();
  await expect(page.getByText(title)).toBeVisible();
  const taskTitle = `Use the interview ${Date.now()}`;
  await page.getByLabel("Task", { exact: true }).fill(taskTitle);
  await page.getByRole("button", { name: "Assign task" }).click();
  await expect(page).toHaveURL(/\/tasks$/);

  await page.getByRole("link", { name: taskTitle }).click();
  await expect(page.getByRole("link", { name: `${title} · v3` })).toBeVisible();

  // A later edit doesn't change the version the task was given.
  await page.goto("/prompts");
  await page.getByRole("link", { name: title }).click();
  await page.getByRole("link", { name: "Edit" }).click();
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("Newer text.");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByTestId("prompt-version")).toHaveCount(4);
  await page.goto("/tasks");
  await page.getByRole("link", { name: taskTitle }).first().click();
  await page.getByRole("link", { name: `${title} · v3` }).click();
  await expect(page.getByTestId("prompt-preview")).toContainText("Act as an HR interviewer");
});

test("a long prompt's preview shows exactly two lines", async ({ page }) => {
  await page.goto("/prompts");
  const preview = page
    .getByTestId("prompt-card")
    .filter({ hasText: "MCQ generator" })
    .locator(".line-clamp-2");
  await expect(preview).toBeVisible();
  const { height, lineHeight } = await preview.evaluate((el) => ({
    height: el.getBoundingClientRect().height,
    lineHeight: parseFloat(getComputedStyle(el).lineHeight),
  }));
  expect(Math.round(height / lineHeight)).toBe(2);
  // And the box around it stops there, so no third line shows in its padding.
  const outer = await preview.evaluate((el) => {
    const parent = el.parentElement as HTMLElement;
    return parent.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom;
  });
  expect(outer).toBeGreaterThan(0);
});

test("the library searches and filters by tag", async ({ page }) => {
  await page.goto("/prompts");
  await expect(page.getByTestId("prompt-card").filter({ hasText: "MCQ generator" })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "tmp/prompts-390-light.png" });

  await page.getByRole("button", { name: "Coding Lab" }).click();
  await expect(page.getByTestId("prompt-card").filter({ hasText: "MCQ generator" })).toHaveCount(0);
  await expect(page.getByTestId("prompt-card").filter({ hasText: "Code reviewer" })).toBeVisible();
  await page.getByRole("button", { name: "All", exact: true }).click();

  await page.getByPlaceholder("Search prompts").fill("multiple-choice");
  await expect(page.getByTestId("prompt-card").filter({ hasText: "MCQ generator" })).toBeVisible();
  await expect(page.getByTestId("prompt-card").filter({ hasText: "Code reviewer" })).toHaveCount(0);
});
