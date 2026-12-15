import { expect, type Page, test } from "@playwright/test";
import { signIn } from "./helpers";

// Step 4.08: drafted updates. That every number in a draft is in the facts, and that a draft never saves or publishes
// itself, is tested with recorded answers in apps/worker/test/drafted-updates.test.ts. Here: the screens, with the AI
// answers fixed, and the real routes for saving, editing, copying, downloading and deleting.

const ORIGIN = { origin: "http://localhost:5173" };
const madeUpdates: string[] = [];

/** The month before this one, as the screen picks it by default. */
function lastMonth() {
  const now = new Date();
  const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15));
  return month.toISOString().slice(0, 7);
}

const FACTS = [
  {
    id: "f1",
    label: "Tasks approved in the month",
    value: 14,
    source: { label: "Shipped", path: "/shipped" },
  },
  {
    id: "f2",
    label: "Per cent of tasks approved in the month that passed on the first hand-in",
    value: 71,
    source: { label: "Shipped", path: "/shipped" },
  },
  {
    id: "f3",
    label: 'Per cent progress on the goal "Ten paying teams" (On track)',
    value: 40,
    source: { label: "Goals", path: "/goals" },
  },
  {
    id: "f4",
    label: "Tasks due in the month that missed their deadline",
    value: 2,
    source: { label: "Tasks", path: "/tasks" },
  },
];

const section = (key: string, heading: string, text: string, numbers: string[], dropped = 0) => ({
  key,
  heading,
  text,
  numbers: numbers.map((n) => ({
    text: n,
    factIds: FACTS.filter((f) => String(f.value) === n).map((f) => f.id),
  })),
  dropped,
});

async function withAi(page: Page) {
  await page.route("**/api/ai/status", (route) =>
    route.fulfill({
      json: { available: true, reason: null, languages: ["en"], preReviewOwn: false },
    }),
  );
  const asked: unknown[] = [];
  await page.route("**/api/ai/monthly-update", async (route) => {
    const body = route.request().postDataJSON() as { month: string; audience: string };
    asked.push(body);
    await route.fulfill({
      json: {
        month: body.month,
        audience: body.audience,
        facts: FACTS,
        sections: [
          section(
            "highlights",
            "Highlights",
            "We approved 14 tasks, and 71% passed on the first hand-in.",
            ["14", "71"],
            1,
          ),
          section("goals", "Progress on goals", "Ten paying teams is 40% of the way there.", [
            "40",
          ]),
          section(
            "slipped",
            "What slipped and why",
            "2 tasks missed their deadline while we moved people to the launch.",
            ["2"],
          ),
          section("next", "What is next", "Finish the pricing page.", []),
          section("asks", "Asks", "Introductions to teams who run interns.", []),
        ],
      },
    });
  });
  return asked;
}

test.describe("monthly updates", () => {
  test.use({ viewport: { width: 1280, height: 900 } });
  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    for (const id of madeUpdates.splice(0)) {
      await page.request.delete(`/api/updates/${id}`, { headers: ORIGIN });
    }
  });

  test("the real facts for last month name no one and link inside the app", async ({ page }) => {
    const res = await page.request.get(`/api/updates/facts?month=${lastMonth()}`);
    expect(res.ok()).toBe(true);
    const body = (await res.json()) as {
      facts: { label: string; source: { path: string } }[];
    };
    expect(body.facts.length).toBeGreaterThan(0);
    for (const fact of body.facts) {
      expect(fact.source.path).toMatch(/^\/[^/]/);
      expect(fact.label).not.toContain("Asha");
    }
  });

  test("an owner writes one by hand, saves, edits, copies, downloads and deletes it", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto("/review");
    await page.getByTestId("updates-link").click();
    await expect(page.getByRole("heading", { name: "Monthly updates" })).toBeVisible();
    await page.getByRole("button", { name: "Write an update" }).click();
    await page.getByLabel("For").selectOption("mentor");
    // AI is off locally, so writing it by hand is the main button.
    await expect(page.getByRole("button", { name: "Draft it for me" })).toHaveCount(0);
    await page.getByRole("button", { name: "Write it myself" }).click();

    const body = page.getByTestId("update-body");
    await expect(body).toHaveValue(/^## Highlights\n/);
    await expect(page.getByTestId("update-facts")).toBeVisible();
    await body.fill("## Highlights\n\nWe shipped 9999 things.");
    await expect(page.getByTestId("update-unknown-numbers")).toContainText("9999");
    await body.fill("## Highlights\n\nA calm month, with the **pricing page** done.");
    await expect(page.getByTestId("update-unknown-numbers")).toHaveCount(0);

    const saved = page.waitForResponse(
      (res) => res.url().endsWith("/api/updates") && res.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Save update" }).click();
    const id = ((await (await saved).json()) as { id: string }).id;
    madeUpdates.push(id);
    await expect(page).toHaveURL(new RegExp(`/updates/${id}$`));
    await expect(page.getByRole("heading", { name: / · A mentor$/ })).toBeVisible();

    await page.getByTestId("update-body").fill("## Highlights\n\nA calm month, all told.");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();

    await page.getByRole("button", { name: "Copy as plain text" }).click();
    await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      "Highlights\n\nA calm month, all told.",
    );

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Download markdown" }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/^tishu-update-\d{4}-\d\d-mentor\.md$/);

    await page.goto("/updates");
    await expect(page.getByTestId("updates-list").getByRole("link").first()).toBeVisible();
    await page.goto(`/updates/${id}`);
    await page.getByRole("button", { name: "Delete" }).click();
    await page.getByRole("button", { name: "Delete" }).click();
    await expect(page).toHaveURL(/\/updates$/);
    expect((await page.request.get(`/api/updates/${id}`)).status()).toBe(404);
    madeUpdates.splice(madeUpdates.indexOf(id), 1);
  });

  test("a drafted update shows each number beside its source, and is saved only by hand", async ({
    page,
  }) => {
    const asked = await withAi(page);
    const count = async () =>
      ((await (await page.request.get("/api/updates")).json()) as { updates: unknown[] }).updates
        .length;
    const before = await count();
    await page.goto("/updates");
    await page.getByRole("button", { name: "Write an update" }).click();
    await page.getByLabel("For").selectOption("investor");
    await page.getByRole("button", { name: "Draft it for me" }).click();
    expect(asked).toEqual([{ month: lastMonth(), audience: "investor" }]);

    await expect(page.getByText("Not saved yet.")).toBeVisible();
    await expect(page.getByTestId("update-body")).toHaveValue(
      /^## Highlights\n\nWe approved 14 tasks/,
    );
    await expect(page.getByTestId("update-dropped")).toContainText("1 sentence was left out");
    const numbers = page.getByTestId("update-numbers");
    await expect(numbers.getByRole("listitem")).toHaveCount(4);
    await expect(numbers.getByRole("listitem").first()).toContainText(
      "14Tasks approved in the month",
    );
    expect(await count()).toBe(before);

    const saved = page.waitForResponse(
      (res) => res.url().endsWith("/api/updates") && res.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Save update" }).click();
    madeUpdates.push(((await (await saved).json()) as { id: string }).id);
    await expect(page.getByRole("heading", { name: / · Investors$/ })).toBeVisible();
  });

  test("the weekly review's summary only fills the notes box", async ({ page, request }) => {
    const run = await request.get("http://localhost:8787/__scheduled?cron=*/5+*+*+*+*");
    expect(run.ok()).toBe(true);
    const list = (await (await request.get("/api/reviews")).json()) as {
      reviews: { id: string }[];
    };
    const reviewId = list.reviews[0]!.id;
    // Whatever another spec did to the real review, show it here as an unpublished draft.
    const real = (await (await request.get(`/api/reviews/${reviewId}`)).json()) as object;
    await page.route(`**/api/reviews/${reviewId}`, (route) =>
      route.fulfill({
        json: { ...real, publishedAt: null, publishedBy: null, notesMd: "", canManage: true },
      }),
    );
    await withAi(page);
    const asked: string[] = [];
    await page.route("**/api/ai/review-summary", async (route) => {
      asked.push((route.request().postDataJSON() as { reviewId: string }).reviewId);
      await route.fulfill({
        json: {
          facts: FACTS,
          sections: [
            section("shipped", "Shipped", "We approved 14 tasks this week.", ["14"]),
            section("slipped", "Slipped", "2 tasks slipped past their deadline.", ["2"]),
            section("next", "Next", "Close out the pricing page.", []),
          ],
        },
      });
    });
    await page.goto(`/review/${reviewId}`);
    await page.getByRole("button", { name: "Draft the summary" }).click();
    expect(asked).toEqual([reviewId]);
    const draft = page.getByTestId("review-summary");
    await expect(draft).toContainText("We approved 14 tasks this week.");
    await expect(draft.getByTestId("update-numbers").getByRole("listitem")).toHaveCount(2);
    await draft.getByRole("button", { name: "Add to my notes" }).click();
    await expect(page.getByLabel(/What you want the team to take/)).toHaveValue(
      "**Shipped.** We approved 14 tasks this week.\n\n**Slipped.** 2 tasks slipped past their deadline.\n\n**Next.** Close out the pricing page.",
    );
    // Still a draft: the owner saves and publishes as before.
    await expect(page.getByText("Draft", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Publish", exact: true })).toBeVisible();
  });

  test("a member can't open updates", async ({ browser }) => {
    const context = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      baseURL: "http://localhost:5173",
    });
    const page = await context.newPage();
    await signIn(page, "asha.rao@example.com");
    await page.goto("/updates");
    await expect(
      page.getByText("Monthly updates are for the team's owners and admins."),
    ).toBeVisible();
    expect((await page.request.get("/api/updates")).status()).toBe(404);
    await context.close();
  });

  // No design file: screenshots at both sizes in both themes, for the owner to approve.
  test("screenshots of a drafted update and the review summary", async ({ page, request }) => {
    test.setTimeout(150_000);
    await withAi(page);
    const list = (await (await request.get("/api/reviews")).json()) as {
      reviews: { id: string }[];
    };
    const reviewId = list.reviews[0]?.id;
    if (reviewId) {
      const real = (await (await request.get(`/api/reviews/${reviewId}`)).json()) as object;
      await page.route(`**/api/reviews/${reviewId}`, (route) =>
        route.fulfill({
          json: { ...real, publishedAt: null, publishedBy: null, notesMd: "", canManage: true },
        }),
      );
      await page.route("**/api/ai/review-summary", (route) =>
        route.fulfill({
          json: {
            facts: FACTS,
            sections: [
              section("shipped", "Shipped", "We approved 14 tasks this week.", ["14"]),
              section("slipped", "Slipped", "2 tasks slipped past their deadline.", ["2"]),
              section("next", "Next", "Close out the pricing page.", []),
            ],
          },
        }),
      );
    }
    for (const size of [
      { name: "390", width: 390, height: 844 },
      { name: "1280", width: 1280, height: 900 },
    ]) {
      await page.setViewportSize({ width: size.width, height: size.height });
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto("/updates");
        await page.getByRole("button", { name: "Write an update" }).click();
        await page.getByRole("button", { name: "Draft it for me" }).click();
        await page.getByTestId("update-numbers").waitFor();
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({
          path: `tmp/updates-${size.name}-${scheme}.png`,
          fullPage: true,
        });
        if (reviewId) {
          await page.goto(`/review/${reviewId}`);
          await page.getByRole("button", { name: "Draft the summary" }).click();
          const draft = page.getByTestId("review-summary");
          await draft.waitFor();
          await draft.scrollIntoViewIfNeeded();
          await page.evaluate(() => document.fonts.ready);
          await page.screenshot({ path: `tmp/review-summary-${size.name}-${scheme}.png` });
        }
      }
    }
  });
});
