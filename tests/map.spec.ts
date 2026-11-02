import { type APIRequestContext, type Browser, expect, test } from "@playwright/test";

const ORIGIN = { origin: "http://localhost:5173" };

/** A new intern, signed in, who's only on Coding Lab. */
async function joinAsCodingIntern(
  browser: Browser,
  request: APIRequestContext,
  viewport: { width: number; height: number },
) {
  const options = await request.get("/api/members/options");
  const { projects } = (await options.json()) as { projects: { id: string; name: string }[] };
  const coding = projects.find((p) => p.name === "Coding Lab")?.id;
  const created = await request.post("/api/members", {
    headers: ORIGIN,
    data: { name: `Map ${Date.now()}`, role: "intern", projectIds: [coding] },
  });
  const { code } = (await created.json()) as { code: string };
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport,
  });
  const page = await context.newPage();
  await page.goto("/join");
  await page.getByLabel("Team code").fill("KOVAAN-4821");
  await page.getByLabel("Your member code").fill(code);
  await page.getByRole("button", { name: "Join team" }).click();
  await page.getByRole("link", { name: "See my tasks" }).click();
  await page.getByRole("heading", { name: "Due soon" }).waitFor();
  return { context, page };
}

test.describe("on a laptop", () => {
  test.use({ viewport: { width: 1280, height: 860 } });

  test("shows the wired tree, and a box opens its side panel", async ({ page }) => {
    await page.goto("/map");
    const map = page.getByTestId("project-map");
    await expect(page.getByRole("heading", { name: "KovaanOS project map" })).toBeVisible();
    for (const name of ["KovaanOS", "Labs", "Coding Lab", "Contest portal", "Website & content"]) {
      await expect(map.getByRole("button", { name })).toBeVisible();
    }
    // Wires between them.
    await expect(map.locator(".react-flow__edge")).toHaveCount(8);

    const panel = page.getByRole("complementary", { name: "KovaanOS details" });
    await expect(panel.getByText("Everything")).toBeVisible();

    await map.getByRole("button", { name: /Coding Lab/ }).click();
    const coding = page.getByRole("complementary", { name: "Coding Lab details" });
    await expect(coding.getByText("KovaanOS › Labs")).toBeVisible();
    await expect(coding.getByText("Asha Rao · 1 open")).toBeVisible();
    await expect(
      coding.getByTestId("map-task").filter({ hasText: "arrays problem" }),
    ).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: "tmp/map-1280-light.png" });

    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
    await page.screenshot({ path: "tmp/map-1280-dark.png" });
    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));

    // Assign a task here starts from that project.
    await coding.getByRole("link", { name: "+ Assign a task in Coding Lab" }).click();
    await expect(page.getByLabel("Project")).toHaveValue(/.+/);
    await expect(page.getByLabel("Project").locator("option:checked")).toHaveText("Coding Lab");
  });

  test("an admin reorders siblings, by dragging or with the buttons, and it sticks", async ({
    page,
  }) => {
    await page.goto("/map");
    const map = page.getByTestId("project-map");
    const box = (name: string | RegExp) => map.getByRole("button", { name });
    const y = async (name: string | RegExp) => (await box(name).boundingBox())?.y ?? 0;
    await expect(box(/Coding Lab/)).toBeVisible();
    expect(await y("Coding Lab")).toBeLessThan(await y("Electronics Lab"));

    // Drag Coding Lab below Electronics Lab.
    const start = await box(/Coding Lab/).boundingBox();
    const target = await box(/Electronics Lab/).boundingBox();
    if (!start || !target) throw new Error("No boxes");
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
    await page.mouse.down();
    await page.mouse.move(start.x + start.width / 2, target.y + target.height, { steps: 10 });
    await page.mouse.up();
    await expect
      .poll(async () => (await y("Electronics Lab")) < (await y("Coding Lab")))
      .toBe(true);
    await page.reload();
    await expect(box(/Coding Lab/)).toBeVisible();
    expect(await y("Electronics Lab")).toBeLessThan(await y("Coding Lab"));

    // The same with the buttons, for anyone not using a mouse.
    await box(/Coding Lab/).click();
    await page.getByRole("button", { name: "Move up" }).click();
    await expect
      .poll(async () => (await y("Coding Lab")) < (await y("Electronics Lab")))
      .toBe(true);
  });

  test("an intern sees the whole tree, works only in their project, and can't reorder", async ({
    browser,
    request,
  }) => {
    const { context, page } = await joinAsCodingIntern(browser, request, {
      width: 1280,
      height: 860,
    });
    await page.getByRole("link", { name: "Project map" }).click();
    const map = page.getByTestId("project-map");
    for (const name of [/KovaanOS/, /^Labs/, /Coding Lab/, /Contest portal/, /Website & content/]) {
      await expect(map.getByRole("button", { name })).toBeVisible();
    }
    await expect(map.locator(".react-flow__edge")).toHaveCount(8);
    await expect(page.getByText("Dashed boxes are projects you aren’t on.")).toBeVisible();

    // It starts on their own project, with everything they can do there.
    const coding = page.getByRole("complementary", { name: "Coding Lab details" });
    await expect(
      coding.getByTestId("map-task").filter({ hasText: "arrays problem" }),
    ).toBeVisible();
    await expect(coding.getByRole("link", { name: /Assign a task/ })).toBeVisible();
    await expect(coding.getByTestId("map-not-on")).toHaveCount(0);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: "tmp/map-intern-1280-own.png" });

    // Another project: who and how much, but nothing from inside it.
    await map.getByRole("button", { name: /Contest portal/ }).click();
    const contest = page.getByRole("complementary", { name: "Contest portal details" });
    await expect(contest.getByTestId("map-not-on")).toHaveText(
      "You’re not on this project. Ask an admin to add you.",
    );
    await expect(contest.getByText("People on this")).toBeVisible();
    await expect(contest.getByText("Open", { exact: true })).toBeVisible();
    await expect(contest.getByTestId("map-task")).toHaveCount(0);
    await expect(contest.getByRole("link", { name: /Assign a task/ })).toHaveCount(0);
    await expect(contest.getByText("Today’s check-ins")).toHaveCount(0);
    await expect(page.getByText("contest timer")).toHaveCount(0);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: "tmp/map-intern-1280-other.png" });

    // Above their project: they're on part of it.
    await map.getByRole("button", { name: /^Labs/ }).click();
    await expect(
      page.getByRole("complementary", { name: "Labs details" }).getByTestId("map-not-on"),
    ).toHaveText("You’re on part of this. Open your project to see its tasks.");

    await expect(page.getByRole("button", { name: "Move up" })).toHaveCount(0);
    await expect(map.locator(".react-flow__node.draggable")).toHaveCount(0);
    await context.close();
  });
});

test("moving from phone to laptop width brings up the wired tree", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/map");
  await expect(page.getByRole("button", { name: /^KovaanOS/ })).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 860 });
  const map = page.getByTestId("project-map");
  const labs = map.getByRole("button", { name: /Coding Lab/ });
  await expect(labs).toBeVisible();
  // Inside the canvas, not fitted to a size it no longer has.
  const canvas = await map.boundingBox();
  const box = await labs.boundingBox();
  if (!canvas || !box) throw new Error("No map");
  expect(box.x).toBeGreaterThanOrEqual(canvas.x);
  expect(box.x + box.width).toBeLessThanOrEqual(canvas.x + canvas.width);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("folds open, and an opened project lists its tasks", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("link", { name: "Project map" }).click();
    await expect(page.getByRole("heading", { name: "Project map" })).toBeVisible();
    await expect(page.getByTestId("project-map")).toHaveCount(0);

    const labs = page.getByRole("button", { name: /^Labs/ });
    await expect(labs).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByRole("button", { name: /Coding Lab/ })).toHaveCount(0);
    await labs.click();
    const coding = page.getByRole("button", { name: /Coding Lab/ });
    await expect(coding).toBeVisible();
    await coding.click();
    await expect(page.getByTestId("map-task").filter({ hasText: "arrays problem" })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: "tmp/map-390-light.png" });

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(overflow).toBe(false);

    await page.getByTestId("map-task").filter({ hasText: "arrays problem" }).click();
    await expect(page).toHaveURL(/\/tasks\//);
  });

  test("an intern starts with the way down to their project open, and can't see inside others", async ({
    browser,
    request,
  }) => {
    const { context, page } = await joinAsCodingIntern(browser, request, {
      width: 390,
      height: 844,
    });
    await page.getByRole("link", { name: "Project map" }).click();
    await expect(page.getByText("Dashed boxes are projects you aren’t on.")).toBeVisible();

    // Coding Lab is two levels down, and already showing.
    const coding = page.getByRole("button", { name: /Coding Lab/ });
    await expect(coding).toBeVisible();
    await coding.click();
    await expect(page.getByTestId("map-task").filter({ hasText: "arrays problem" })).toBeVisible();

    const contest = page.getByRole("button", { name: /Contest portal/ });
    await expect(contest).toBeVisible();
    await expect(page.getByTestId("map-not-on")).toHaveCount(0);
    await contest.click();
    await expect(page.getByTestId("map-not-on")).toHaveText(
      "You’re not on this project. Ask an admin to add you.",
    );
    await expect(page.getByText("contest timer")).toHaveCount(0);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: "tmp/map-intern-390.png" });

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(overflow).toBe(false);
    await context.close();
  });
});
