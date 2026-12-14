import AxeBuilder from "@axe-core/playwright";
import { expect, type APIRequestContext, type Page, test } from "@playwright/test";

const ORIGIN = { origin: "http://localhost:5173" };

type Screen = { name: string; path: string; ready: string | RegExp };

const SIZES = [
  { name: "390", width: 390, height: 844 },
  { name: "1280", width: 1280, height: 860 },
];
const THEMES = ["light", "dark"] as const;

/** Runs axe on what's on screen. Only serious and critical issues fail, as the guide asks. */
async function seriousIssues(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  return violations
    .filter((issue) => issue.impact === "serious" || issue.impact === "critical")
    .flatMap((issue) =>
      issue.nodes.map((node) => ({
        rule: issue.id,
        target: node.target.join(" "),
        why: (node.any[0]?.message ?? node.failureSummary ?? "").slice(0, 160),
      })),
    );
}

/** Controls too small to tap, on a phone. A checkbox counts by the label around it, and a stretched link by its card. */
async function smallTargets(page: Page) {
  return page.evaluate(() => {
    const MIN = 44;
    const small: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>("a, button, select, input, textarea")) {
      if (el.closest(".react-flow__attribution")) continue;
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0 || el.classList.contains("sr-only")) continue;
      const style = getComputedStyle(el);
      if (style.visibility === "hidden" || style.display === "none") continue;
      if (el.tagName === "INPUT" && (el as HTMLInputElement).type === "file") continue;
      // A link inside a paragraph is part of the text, which WCAG exempts.
      if (el.tagName === "A" && el.parentElement?.tagName === "P") continue;
      if (el.dataset.stretched !== undefined) {
        const card = el.parentElement?.closest<HTMLElement>("[data-card]");
        if (card && card.getBoundingClientRect().height >= MIN) continue;
      }
      const label = el.closest("label");
      const height = label
        ? Math.max(box.height, label.getBoundingClientRect().height)
        : box.height;
      if (height < MIN - 0.5) {
        const name = (el.getAttribute("aria-label") ?? el.textContent ?? el.tagName).trim();
        small.push(`${el.tagName} "${name.slice(0, 40)}" is ${Math.round(height)}px`);
      }
    }
    return small;
  });
}

async function check(page: Page, screen: Screen) {
  await page.getByRole("heading", { name: screen.ready }).first().waitFor({ timeout: 8000 });
  await page.evaluate(() => document.fonts.ready);
  const problems: Record<string, unknown> = {};
  for (const size of SIZES) {
    await page.setViewportSize({ width: size.width, height: size.height });
    // The map's canvas loads separately, on laptops only, and axe needs to see it.
    if (screen.name === "map" && size.name === "1280") {
      await page.locator(".react-flow__node").first().waitFor();
    }
    for (const theme of THEMES) {
      await page.evaluate(
        (value) => document.documentElement.setAttribute("data-theme", value),
        theme,
      );
      // Let colour changes finish, or axe reads a colour on its way.
      await page.waitForTimeout(150);
      await page.screenshot({ path: `tmp/polish/${screen.name}-${size.name}-${theme}.png` });
      const issues = await seriousIssues(page);
      if (issues.length > 0) problems[`axe ${size.name} ${theme}`] = issues;
    }
    const sideways = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    if (sideways) problems[`scrolls sideways at ${size.name}`] = true;
    if (size.name === "390") {
      const small = await smallTargets(page);
      if (small.length > 0) problems["under 44px at 390"] = small;
    }
  }
  expect(problems).toEqual({});
}

async function testData(request: APIRequestContext) {
  const options = await request.get("/api/members/options");
  const { projects } = (await options.json()) as { projects: { id: string; name: string }[] };
  const projectId = projects.find((p) => p.name === "Coding Lab")?.id;
  const madeTask = await request.post("/api/tasks", {
    headers: ORIGIN,
    data: {
      projectId,
      title: "Draft 20 MCQs for Python basics",
      details: "Topics: loops, lists, functions.",
      priority: "high",
      dueAt: Date.now() + 86_400_000,
      checklist: ["Loops: 5 questions", "Lists: 5 questions"],
    },
  });
  const { id: taskId } = (await madeTask.json()) as { id: string };
  await request.post(`/api/tasks/${taskId}/comments`, {
    headers: ORIGIN,
    data: { body: "@Owner is the mix right?" },
  });
  const prompts = await request.get("/api/prompts");
  const { prompts: list } = (await prompts.json()) as { prompts: { id: string; title: string }[] };
  return { taskId, promptId: list.find((p) => p.title === "MCQ generator")?.id ?? "" };
}

const signedIn: ((ids: { taskId: string; promptId: string }) => Screen)[] = [
  () => ({ name: "home", path: "/", ready: "Due soon" }),
  () => ({ name: "tasks", path: "/tasks", ready: "Tasks" }),
  () => ({ name: "newtask", path: "/tasks/new", ready: "New task" }),
  ({ taskId }) => ({ name: "taskdetail", path: `/tasks/${taskId}`, ready: "Draft 20 MCQs" }),
  () => ({ name: "calendar", path: "/tasks/calendar", ready: /\d{4}/ }),
  () => ({ name: "prompts", path: "/prompts", ready: "Prompts" }),
  () => ({ name: "newprompt", path: "/prompts/new", ready: "New prompt" }),
  ({ promptId }) => ({
    name: "promptdetail",
    path: `/prompts/${promptId}`,
    ready: "MCQ generator",
  }),
  ({ promptId }) => ({
    name: "promptfill",
    path: `/prompts/${promptId}/fill`,
    ready: "Fill in & copy",
  }),
  () => ({ name: "notifications", path: "/notifications", ready: "Notifications" }),
  () => ({ name: "team", path: "/team", ready: "Team" }),
  () => ({ name: "checkin", path: "/checkin", ready: "Daily check-in" }),
  () => ({ name: "guides", path: "/guides", ready: "Guides" }),
  () => ({ name: "newguide", path: "/guides/new", ready: "New guide" }),
  () => ({ name: "templates", path: "/templates", ready: "Templates" }),
  () => ({ name: "newtemplate", path: "/templates/new", ready: "New template" }),
  () => ({ name: "map", path: "/map", ready: /map/i }),
  () => ({ name: "search", path: "/search", ready: "Search" }),
  () => ({ name: "send", path: "/send", ready: "Quick Send" }),
  () => ({ name: "admin", path: "/admin", ready: "Members" }),
  () => ({ name: "projects", path: "/admin/projects", ready: "Projects" }),
  () => ({ name: "notfound", path: "/no/such/page", ready: "We can’t find that page" }),
];

const NAMES = [
  "home",
  "tasks",
  "newtask",
  "taskdetail",
  "calendar",
  "prompts",
  "newprompt",
  "promptdetail",
  "promptfill",
  "notifications",
  "team",
  "checkin",
  "guides",
  "newguide",
  "templates",
  "newtemplate",
  "map",
  "search",
  "send",
  "admin",
  "projects",
  "notfound",
];

signedIn.forEach((make, index) => {
  test(`${NAMES[index]}: no serious issues, big enough to tap, no sideways scroll`, async ({
    page,
    request,
  }) => {
    test.setTimeout(60_000);
    const screen = make(await testData(request));
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.goto(screen.path);
    await check(page, screen);
  });
});

for (const screen of [{ name: "signin", path: "/signin", ready: "Join your team" }]) {
  test(`${screen.name}, signed out: the same`, async ({ browser }) => {
    test.setTimeout(60_000);
    const context = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      baseURL: "http://localhost:5173",
    });
    const page = await context.newPage();
    await page.goto(screen.path);
    await check(page, screen);
    await context.close();
  });
}

test("keyboard focus is visible everywhere you can tab to, and Skip to content works", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto("/tasks");
  await page.getByRole("heading", { name: "Tasks" }).first().waitFor();

  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Skip to content" });
  await expect(skip).toBeFocused();
  await expect(skip).toBeVisible();

  const unmarked: string[] = [];
  for (let step = 0; step < 16; step += 1) {
    const marked = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const seen = (node: HTMLElement) => {
        const style = getComputedStyle(node);
        return style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0;
      };
      // A search box's outline is on the box around it.
      const shown = seen(el) || (el.parentElement ? seen(el.parentElement) : false);
      return {
        shown,
        name: `${el.tagName} ${el.getAttribute("aria-label") ?? el.textContent ?? ""}`,
      };
    });
    if (marked && !marked.shown) unmarked.push(marked.name.slice(0, 60));
    await page.keyboard.press("Tab");
  }
  expect(unmarked).toEqual([]);

  await page.goto("/tasks");
  await page.getByRole("heading", { name: "Tasks" }).first().waitFor();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(page.locator("main")).toBeFocused();
});

test("a card can be tapped anywhere, not only on its title", async ({ page, request }) => {
  // Its own task: other tests rely on the seeded ones staying as they are.
  const options = await request.get("/api/members/options");
  const { projects } = (await options.json()) as { projects: { id: string; name: string }[] };
  const title = `Tap anywhere ${Date.now()}`;
  const made = await request.post("/api/tasks", {
    headers: ORIGIN,
    data: { projectId: projects.find((p) => p.name === "Coding Lab")?.id, title },
  });
  const { id } = (await made.json()) as { id: string };
  await request.patch(`/api/tasks/${id}`, { headers: ORIGIN, data: { status: "doing" } });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/tasks");
  await page.getByRole("tab", { name: /In progress/ }).click();
  const card = page.getByTestId("task-card").filter({ hasText: title });
  await card.scrollIntoViewIfNeeded();
  const box = await card.boundingBox();
  if (!box) throw new Error("No card");
  // The empty space to the left of its button, well away from the title.
  await page.mouse.click(box.x + 8, box.y + box.height - 8);
  await expect(page).toHaveURL(new RegExp(`/tasks/${id}$`));

  // Its button still does its own job.
  await page.goto("/tasks");
  await page.getByRole("tab", { name: /In progress/ }).click();
  await card.getByRole("button", { name: "Mark done" }).click();
  await expect(page).toHaveURL(/\/tasks$/);
  await expect(card).toHaveCount(0);
});

test("lists hold a place while they load", async ({ page }) => {
  await page.route("**/api/home", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 800));
    await route.continue();
  });
  await page.goto("/");
  await expect(page.getByRole("status").filter({ hasText: "Loading" }).first()).toBeAttached();
  await expect(page.getByText("Overdue").first()).toBeVisible({ timeout: 10_000 });
});

test("a screen that fails to load says so in plain words", async ({ page }) => {
  await page.route("**/api/tasks?*", (route) => route.fulfill({ status: 500, body: "{}" }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/tasks");
  await expect(page.getByRole("alert").first()).toContainText("Couldn't load tasks", {
    timeout: 15_000,
  });
});
