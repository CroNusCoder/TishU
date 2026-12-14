import AxeBuilder from "@axe-core/playwright";
import { expect, type APIRequestContext, type Browser, type Page, test } from "@playwright/test";
import { e2eEmail, signIn } from "./helpers";

// Step 1.13: the member hands in, the reviewer asks for changes, the member hands in again, the reviewer approves.

const ORIGIN = { origin: "http://localhost:5173" };

async function codingLab(request: APIRequestContext) {
  const res = await request.get("/api/members/options");
  const { projects } = (await res.json()) as { projects: { id: string; name: string }[] };
  const coding = projects.find((p) => p.name === "Coding Lab");
  if (!coding) throw new Error("Coding Lab isn't in the seed");
  return coding;
}

/** Serious or critical axe issues inside the Review section. */
async function reviewIssues(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .include("#review")
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  return violations
    .filter((issue) => issue.impact === "serious" || issue.impact === "critical")
    .map((issue) => `${issue.id}: ${issue.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

async function joinIntern(browser: Browser, request: APIRequestContext, projectId: string) {
  const name = `Ravi ${Date.now()}`;
  const created = await request.post("/api/members", {
    headers: ORIGIN,
    data: { email: e2eEmail(), name, role: "member", projectIds: [projectId] },
  });
  const { member } = (await created.json()) as { member: { id: string; email: string } };
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  await signIn(page, member.email);
  await page.getByRole("heading", { name: "Due soon" }).waitFor();
  return { id: member.id, name, context, page };
}

test("member submits, reviewer asks for changes, member resubmits, reviewer approves", async ({
  browser,
  page,
  request,
}) => {
  const project = await codingLab(request);
  const intern = await joinIntern(browser, request, project.id);
  const title = `Linked list exercises ${Date.now()}`;
  // Made by the admin, so the admin is its reviewer.
  const made = await request.post("/api/tasks", {
    headers: ORIGIN,
    data: {
      projectId: project.id,
      title,
      assigneeId: intern.id,
      dueAt: Date.now() + 2 * 24 * 3600_000,
      checklist: ["Reverse a list", "Find the middle"],
    },
  });
  expect(made.status()).toBe(201);
  const { id } = (await made.json()) as { id: string };

  // The member hands in from the task, with one checklist item still open.
  const member = intern.page;
  await member.goto(`/tasks/${id}`);
  // The tick waits for the server before the box changes, so click and then wait for it rather than `check()`.
  const reverse = member.getByRole("checkbox", { name: "Reverse a list" });
  await reverse.click();
  await expect(reverse).toBeChecked();
  await expect(member.getByTestId("checklist-warning")).toHaveText(
    "1 checklist item is still open. You can hand in anyway.",
  );
  await member.getByLabel("What you did").fill("Both done. **Middle** uses two pointers.");
  await member.getByLabel("Links to the work").fill("http://insecure.example.com");
  await member.getByRole("button", { name: "Hand in for review" }).click();
  await expect(member.getByRole("alert")).toContainText("Links must start with https://");
  await member
    .getByLabel("Links to the work")
    .fill("https://github.com/lab/linked-lists/pull/7\njavascript:alert(1)");
  await member.getByRole("button", { name: "Hand in for review" }).click();
  await expect(member.getByRole("alert")).toContainText("javascript:alert(1)");
  await member.getByLabel("Links to the work").fill("https://github.com/lab/linked-lists/pull/7");
  await member.evaluate(() => document.fonts.ready);
  await member.screenshot({ path: "tmp/review-390-handin.png", fullPage: true });
  await member.getByRole("button", { name: "Hand in for review" }).click();
  await expect(member.getByText("Waiting for Owner to review.")).toBeVisible();
  await expect(member.getByLabel("Status")).toHaveCount(0);

  // The reviewer finds it on Home and asks for changes.
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/");
  const toReview = page.getByRole("heading", { name: "To review" });
  await expect(toReview).toBeVisible();
  await page.getByRole("button", { name: `Review: ${title}` }).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${id}#review$`));
  const link = page.getByRole("link", { name: "https://github.com/lab/linked-lists/pull/7" });
  await expect(link).toHaveAttribute("rel", "noopener noreferrer nofollow");
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(page.getByTestId("review-round").locator("strong")).toHaveText("Middle");
  await page.getByRole("button", { name: "Ask for changes" }).click();
  await expect(page.getByRole("alert")).toHaveText("Say what to change, so they know what to fix.");
  await page.getByLabel(`Note to ${intern.name}`).fill("Add a test for an empty list.");
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "tmp/review-1280-review.png", fullPage: true });
  expect(await reviewIssues(page)).toEqual([]);
  await page.getByRole("button", { name: "Ask for changes" }).click();
  await expect(page.getByTestId("review-round")).toContainText("Changes asked");

  // The board shows it back in progress, marked Changes asked.
  await member.goto("/tasks");
  await member.getByRole("tab", { name: /In progress/ }).click();
  const card = member.getByTestId("task-card").filter({ hasText: title });
  await expect(card).toContainText("Changes asked");
  await card.getByRole("button", { name: "Hand in" }).click();
  await expect(member).toHaveURL(/#review$/);
  await expect(member.getByTestId("review-round")).toContainText("Add a test for an empty list.");

  // The member hands in again.
  await member.getByLabel("What you did").fill("Added the empty list test.");
  await member.getByRole("button", { name: "Hand in for review" }).click();
  await expect(member.getByTestId("review-round")).toHaveCount(2);

  // The reviewer approves from the In review column.
  await page.goto("/tasks");
  await expect(page.getByRole("region", { name: "In review" })).toContainText(title);
  await page.goto(`/tasks/${id}`);
  await page.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByTestId("review-round").last()).toContainText("Approved");
  await expect(page.getByLabel("Status")).toHaveValue("done");

  // The member sees the whole history, in order.
  await member.reload();
  const rounds = member.getByTestId("review-round");
  await expect(rounds.nth(0)).toContainText("handed in round 1");
  await expect(rounds.nth(0)).toContainText("Changes asked");
  await expect(rounds.nth(1)).toContainText("handed in round 2");
  await expect(rounds.nth(1)).toContainText("Approved");
  await expect(member.getByRole("button", { name: "Hand in for review" })).toHaveCount(0);
  await member.getByRole("heading", { name: "Review", exact: true }).scrollIntoViewIfNeeded();
  await member.evaluate(() => document.fonts.ready);
  await member.screenshot({ path: "tmp/review-390-history.png" });
  expect(await reviewIssues(member)).toEqual([]);

  await intern.context.close();
});

test("a task with no reviewer has no hand-in step", async ({ page, request }) => {
  const project = await codingLab(request);
  const made = await request.post("/api/tasks", {
    headers: ORIGIN,
    data: { projectId: project.id, title: `Tidy the shelf ${Date.now()}`, reviewerId: null },
  });
  const { id } = (await made.json()) as { id: string };
  await page.goto(`/tasks/${id}`);
  await expect(page.getByLabel("Status")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Review", exact: true })).toHaveCount(0);
  await page.getByLabel("Status").selectOption({ label: "Done" });
  await expect(page.getByLabel("Status")).toHaveValue("done");
});
