import { expect, test } from "@playwright/test";

const ORIGIN = { origin: "http://localhost:5173" };

test("assigning a task reaches the assignee's bell and inbox, and tapping it opens the task", async ({
  browser,
  request,
}) => {
  const options = await request.get("/api/members/options");
  const { projects } = (await options.json()) as { projects: { id: string; name: string }[] };
  const projectId = projects.find((p) => p.name === "Coding Lab")?.id;
  const created = await request.post("/api/members", {
    headers: ORIGIN,
    data: { name: `Inbox ${Date.now()}`, role: "intern", projectIds: [projectId] },
  });
  const { code, member } = (await created.json()) as { code: string; member: { id: string } };

  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  await page.goto("/join");
  await page.getByLabel("Team code").fill("KOVAAN-4821");
  await page.getByLabel("Your member code").fill(code);
  await page.getByRole("button", { name: "Join team" }).click();
  await page.getByRole("link", { name: "See my tasks" }).click();
  await expect(page.getByRole("link", { name: "Notifications" })).toBeVisible();

  const title = `Bell task ${Date.now()}`;
  await request.post("/api/tasks", {
    headers: ORIGIN,
    data: { projectId, title, assigneeId: member.id },
  });
  await request.post("/api/tasks", {
    headers: ORIGIN,
    data: { projectId, title: `${title} two`, assigneeId: member.id },
  });

  await page.reload();
  const bell = page.getByRole("link", { name: "Notifications, 2 new" });
  await expect(bell).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "tmp/home-390-bell.png" });
  await bell.click();

  await expect(page.getByRole("heading", { name: "Notifications" })).toBeVisible();
  await expect(page.getByRole("button", { name: "All · 2 new" })).toBeVisible();
  await expect(page.getByText("Today")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "tmp/notifications-390-light.png" });

  await page.getByRole("button", { name: "Deadlines" }).click();
  await expect(page.getByText("Nothing here yet")).toBeVisible();
  await page.getByRole("button", { name: "Updates" }).click();
  await expect(page.getByTestId("notification")).toHaveCount(2);

  // Opening one marks it read and goes to the task.
  await page
    .getByTestId("notification")
    .filter({ hasText: `"${title}"` })
    .click();
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();

  await page.goto("/");
  await expect(page.getByRole("link", { name: "Notifications, 1 new" })).toBeVisible();
  await page.goto("/notifications");
  await page.getByRole("button", { name: "Mark all read" }).click();
  await expect(page.getByRole("img", { name: "Unread" })).toHaveCount(0);
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Notifications", exact: true })).toBeVisible();

  await context.close();
});
