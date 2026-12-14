import { mkdirSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { e2eEmail, signIn } from "./helpers";

// Step 1.18: takes the three screenshots the public page shows, from the real app with the seed's made-up names.
// `pnpm landing:shots` runs it and writes apps/web/public/landing/*.jpg; a normal e2e run skips it.
test.skip(!process.env.LANDING_SHOTS, "Only when retaking the landing page screenshots");

const ORIGIN = { origin: "http://localhost:5173" };
const OUT = "apps/web/public/landing";

async function shoot(page: Page, name: string) {
  mkdirSync(OUT, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${OUT}/${name}.jpg`, type: "jpeg", quality: 72 });
}

test("the map, a task with its guide, and a review", async ({ browser, page, request }) => {
  const options = await (await request.get("/api/members/options")).json();
  const coding = (options as { projects: { id: string; name: string }[] }).projects.find(
    (p) => p.name === "Coding Lab",
  );
  if (!coding) throw new Error("Coding Lab isn't in the seed");

  // The map, as the founder sees it on a laptop.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/map");
  await expect(page.getByTestId("project-map")).toBeVisible();
  await shoot(page, "map");

  // A task that teaches: its checklist and the project's guide.
  const guide = await request.post("/api/guides", {
    headers: ORIGIN,
    data: {
      projectId: coding.id,
      title: "How we write practice questions",
      body: [
        "Each set has **10 questions**, easiest first.",
        "",
        "1. Write the question and the expected output.",
        "2. Add two edge cases: an empty input and the largest input.",
        "3. Run every answer yourself before handing in.",
        "",
        "Stuck for more than 30 minutes? Ask in the task's comments.",
      ].join("\n"),
    },
  });
  expect(guide.status()).toBe(201);

  const created = await request.post("/api/members", {
    headers: ORIGIN,
    data: { email: e2eEmail(), name: "Ravi Kumar", role: "member", projectIds: [coding.id] },
  });
  const { member } = (await created.json()) as { member: { id: string; email: string } };
  const task = await request.post("/api/tasks", {
    headers: ORIGIN,
    data: {
      projectId: coding.id,
      title: "Practice set: linked lists",
      details: "Ten questions for the second-year batch, from reversing a list to finding a loop.",
      assigneeId: member.id,
      dueAt: Date.now() + 2 * 24 * 3600_000,
      checklist: ["Reverse a list", "Find the middle", "Detect a loop"],
    },
  });
  expect(task.status()).toBe(201);
  const { id } = (await task.json()) as { id: string };

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/tasks/${id}`);
  await expect(page.getByTestId("task-guide").first()).toBeVisible();
  // The checklist above, the guide below.
  await page.evaluate(() =>
    document.getElementById("task-guides")?.scrollIntoView({ block: "center" }),
  );
  await shoot(page, "guide");

  // A review: the intern hands it in, and the reviewer opens it.
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
  });
  const intern = await context.newPage();
  await signIn(intern, member.email);
  const handedIn = await intern.request.post(`/api/tasks/${id}/submit`, {
    headers: ORIGIN,
    data: {
      note: "All ten questions are in, with answers. Detect a loop has two extra edge cases.",
      links: ["https://github.com/example/practice-sets/pull/12"],
    },
  });
  expect(handedIn.status()).toBe(200);
  await context.close();

  // The page is already on this task, so a hash change alone wouldn't load the handed-in state.
  await page.goto(`/tasks/${id}#review`);
  await page.reload();
  await expect(page.getByRole("button", { name: "Approve" })).toBeVisible();
  await page.evaluate(() => document.getElementById("review")?.scrollIntoView({ block: "start" }));
  await shoot(page, "review");
});
