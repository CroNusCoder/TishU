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
      // Hidden from people and out of the tab order, like the landing page's honeypot field.
      if (el.closest('[aria-hidden="true"]') && el.tabIndex < 0) continue;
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

type Ids = {
  taskId: string;
  promptId: string;
  guideId: string;
  templateId: string;
  certificateId: string;
  publicId: string;
  youId: string;
  ashaId: string;
};

async function json<T>(res: Promise<{ json(): Promise<unknown> }>) {
  return (await (await res).json()) as T;
}

// The data is made once for the whole file, in a project of its own, and archived afterwards. Made per test in Coding
// Lab, it piled up there and broke the guide and home specs that run later.
async function testData(request: APIRequestContext): Promise<Ids> {
  const made = await request.post("/api/projects", {
    headers: ORIGIN,
    data: { name: `A11y desk ${Date.now()}`, status: "live" },
  });
  expect(made.status()).toBe(201);
  const { id: projectId } = (await made.json()) as { id: string };
  cleanUp.projectId = projectId;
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
  const { prompts: list } = await json<{ prompts: { id: string; title: string }[] }>(
    request.get("/api/prompts"),
  );
  const guide = await json<{ id: string }>(
    request.post("/api/guides", {
      headers: ORIGIN,
      data: { projectId, title: `Practice questions ${Date.now()}`, body: "Easiest **first**." },
    }),
  );
  const { templates } = await json<{ templates: { id: string }[] }>(request.get("/api/templates"));
  const me = await json<{ member: { id: string } }>(request.get("/api/me"));
  const { members } = await json<{ members: { id: string; name: string }[] }>(
    request.get("/api/members"),
  );
  const ashaId = members.find((m) => m.name === "Asha Rao")?.id ?? "";
  const facts = await json<{ fromDay: string; toDay: string }>(
    request.get(`/api/certificates/facts?memberId=${ashaId}`),
  );
  const certificate = await json<{ id: string; publicId: string }>(
    request.post("/api/certificates", {
      headers: ORIGIN,
      data: {
        memberId: ashaId,
        kind: "certificate",
        roleTitle: "Programming intern",
        fromDay: facts.fromDay,
        toDay: facts.toDay,
        summaryMd: "Wrote problem sets for the coding lab.",
        taskIds: [],
      },
    }),
  );
  cleanUp.certificateId = certificate.id;
  return {
    taskId,
    promptId: list.find((p) => p.title === "MCQ generator")?.id ?? "",
    guideId: guide.id,
    templateId: templates[0]?.id ?? "",
    certificateId: certificate.id,
    publicId: certificate.publicId,
    youId: me.member.id,
    ashaId,
  };
}

const cleanUp: { projectId?: string; certificateId?: string } = {};
let ids: Ids;

test.beforeAll(async ({ request }) => {
  ids = await testData(request);
});

test.afterAll(async ({ request }) => {
  // The API takes JSON bodies only, so even an empty one says so.
  if (cleanUp.certificateId) {
    await request.post(`/api/certificates/${cleanUp.certificateId}/revoke`, {
      headers: ORIGIN,
      data: {},
    });
  }
  if (cleanUp.projectId) {
    const archived = await request.post(`/api/projects/${cleanUp.projectId}/archive`, {
      headers: ORIGIN,
      data: {},
    });
    expect(archived.ok()).toBe(true);
  }
});

const signedIn: [string, (ids: Ids) => Omit<Screen, "name">][] = [
  ["home", () => ({ path: "/", ready: "Due soon" })],
  ["tasks", () => ({ path: "/tasks", ready: "Tasks" })],
  ["taskslist", () => ({ path: "/tasks?layout=list&due=week", ready: "Tasks" })],
  ["newtask", () => ({ path: "/tasks/new", ready: "New task" })],
  ["taskdetail", ({ taskId }) => ({ path: `/tasks/${taskId}`, ready: "Draft 20 MCQs" })],
  ["edittask", ({ taskId }) => ({ path: `/tasks/${taskId}/edit`, ready: "Edit task" })],
  ["calendar", () => ({ path: "/tasks/calendar", ready: /\d{4}/ })],
  ["library", () => ({ path: "/library", ready: "Library" })],
  ["prompts", () => ({ path: "/prompts", ready: "Prompts" })],
  ["newprompt", () => ({ path: "/prompts/new", ready: "New prompt" })],
  ["promptdetail", ({ promptId }) => ({ path: `/prompts/${promptId}`, ready: "MCQ generator" })],
  ["editprompt", ({ promptId }) => ({ path: `/prompts/${promptId}/edit`, ready: "Edit prompt" })],
  [
    "promptfill",
    ({ promptId }) => ({ path: `/prompts/${promptId}/fill`, ready: "Fill in & copy" }),
  ],
  ["notifications", () => ({ path: "/notifications", ready: "Notifications" })],
  ["team", () => ({ path: "/team", ready: "Team" })],
  ["checkin", () => ({ path: "/checkin", ready: "Daily check-in" })],
  ["guides", () => ({ path: "/guides", ready: "Guides" })],
  ["newguide", () => ({ path: "/guides/new", ready: "New guide" })],
  ["guidedetail", ({ guideId }) => ({ path: `/guides/${guideId}`, ready: "Practice questions" })],
  ["editguide", ({ guideId }) => ({ path: `/guides/${guideId}/edit`, ready: "Edit guide" })],
  ["templates", () => ({ path: "/templates", ready: "Templates" })],
  ["newtemplate", () => ({ path: "/templates/new", ready: "New template" })],
  [
    "edittemplate",
    ({ templateId }) => ({ path: `/templates/${templateId}/edit`, ready: "Edit template" }),
  ],
  ["map", () => ({ path: "/map", ready: /map/i })],
  ["search", () => ({ path: "/search", ready: "Search" })],
  ["capture", () => ({ path: "/capture", ready: "Quick capture" })],
  ["send", () => ({ path: "/send", ready: "Quick Send" })],
  ["admin", () => ({ path: "/admin", ready: "Members" })],
  ["projects", () => ({ path: "/admin/projects", ready: "Projects" })],
  ["ai", () => ({ path: "/admin/ai", ready: "AI use" })],
  ["usage", () => ({ path: "/admin/usage", ready: "Plan and usage" })],
  ["certificates", () => ({ path: "/certificates", ready: "Certificates" })],
  ["review", () => ({ path: "/review", ready: "Weekly review" })],
  ["goals", () => ({ path: "/goals", ready: "Goals" })],
  ["newgoal", () => ({ path: "/goals/new", ready: "Add a goal" })],
  ["decisions", () => ({ path: "/decisions", ready: "Decisions" })],
  ["newdecision", () => ({ path: "/decisions/new", ready: "Record a decision" })],
  ["shipped", () => ({ path: "/shipped", ready: "Shipped this week" })],
  ["newcertificate", () => ({ path: "/certificates/new", ready: "Issue a certificate" })],
  [
    "certificate",
    ({ certificateId }) => ({ path: `/certificates/${certificateId}`, ready: /Certificate for/ }),
  ],
  ["handover", ({ youId }) => ({ path: `/handover/${youId}`, ready: /handover/ })],
  [
    "handoverwizard",
    ({ ashaId }) => ({ path: `/admin/handover/${ashaId}?action=end`, ready: "End Asha Rao" }),
  ],
  ["notfound", () => ({ path: "/no/such/page", ready: "We can’t find that page" })],
];

for (const [name, make] of signedIn) {
  test(`${name}: no serious issues, big enough to tap, no sideways scroll`, async ({ page }) => {
    test.setTimeout(60_000);
    const screen = { name, ...make(ids) };
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.goto(screen.path);
    await check(page, screen);
  });
}

const signedOutScreens: [string, (ids: Ids) => Omit<Screen, "name">][] = [
  ["signin", () => ({ path: "/signin", ready: "Join your team" })],
  ["landing", () => ({ path: "/", ready: "Know what your team is doing" })],
  ["verify", ({ publicId }) => ({ path: `/verify/${publicId}`, ready: "Check a certificate" })],
  ["portfolio-missing", () => ({ path: "/p/nobody-here", ready: "Page not found" })],
  [
    "notfound-signedout",
    () => ({ path: "/no/such/page", ready: /We can’t find that page|Sign in/ }),
  ],
];

for (const [name, make] of signedOutScreens) {
  test(`${name}, signed out: the same`, async ({ browser }) => {
    test.setTimeout(60_000);
    const screen = { name, ...make(ids) };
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
  // The tab is the status filter (step 3.10), so the page stays on it.
  await expect(page).toHaveURL(/\/tasks\?status=doing$/);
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
