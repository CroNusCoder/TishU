import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

// Step 3.06. Map overlays on the seeded team, plus a project of the test's own that has open work and no guide, which
// is archived at the end so later specs don't see it. No design file: the screens are saved at 390 and 1280, light
// and dark, for the owner's review.

const ORIGIN = { origin: "http://localhost:5173" };
const OVERLAYS = ["Guides", "Ending soon", "Workload", "Goals"] as const;

async function serious(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  return violations
    .filter((issue) => issue.impact === "serious" || issue.impact === "critical")
    .map((issue) => `${issue.id}: ${issue.nodes.map((node) => node.target.join(" ")).join(", ")}`);
}

/** The switch's radios are hidden behind their labels, so this presses the label, as a person does. */
async function pick(page: Page, overlay: string) {
  const group = page.getByRole("group", { name: "Show on the map" });
  await group.getByText(overlay, { exact: true }).click();
  await expect(group.getByRole("radio", { name: overlay })).toBeChecked();
}

test("an owner switches overlays on the map, and a written guide clears its mark", async ({
  page,
  request,
}) => {
  const name = `Overlay desk ${Date.now()}`;
  const made = await request.post("/api/projects", {
    headers: ORIGIN,
    data: { name, status: "live" },
  });
  expect(made.status()).toBe(201);
  const { id: projectId } = (await made.json()) as { id: string };

  try {
    const task = await request.post("/api/tasks", {
      headers: ORIGIN,
      data: { projectId, title: "Write the lab safety sheet" },
    });
    expect(task.status()).toBe(201);

    for (const width of [390, 1280]) {
      for (const scheme of ["light", "dark"] as const) {
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto("/map");
        if (width === 1280) await page.locator(".react-flow__node").first().waitFor();
        for (const overlay of OVERLAYS) {
          await pick(page, overlay);
          await expect(page.getByTestId("overlay-legend")).toBeVisible();
          if (width === 390) {
            await expect(
              page.getByTestId("overlay-item").or(page.getByTestId("overlay-empty")).first(),
            ).toBeVisible();
          }
          await page.evaluate(() => document.fonts.ready);
          const slug = overlay.toLowerCase().replace(" ", "-");
          await page.screenshot({
            path: `tmp/map-overlay-${slug}-${width}-${scheme}.png`,
            fullPage: width === 390,
          });
          expect(await serious(page), `${overlay} at ${width} ${scheme}`).toEqual([]);
        }
      }
    }

    // Phone: the Guides list names the new project.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/map");
    await pick(page, "Guides");
    await expect(page.getByTestId("overlay-item").filter({ hasText: name })).toContainText(
      "1 open task, no guide",
    );

    // Laptop: its box carries the mark.
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/map");
    await pick(page, "Guides");
    const box = page.locator(".react-flow__node").filter({ hasText: name });
    await expect(box.getByTestId("map-mark")).toHaveText(/No guide/);

    // Writing its guide clears the mark.
    const guide = await request.post("/api/guides", {
      headers: ORIGIN,
      data: { projectId, title: `Safety ${Date.now()}`, body: "Goggles **on**." },
    });
    expect(guide.ok()).toBe(true);
    await page.reload();
    await pick(page, "Guides");
    await expect(page.getByTestId("overlay-legend")).toBeVisible();
    await expect(box).toBeVisible();
    await expect(box.getByTestId("map-mark")).toHaveCount(0);

    // Health only takes the marks away.
    await pick(page, "Workload");
    await pick(page, "Health only");
    await expect(page.getByTestId("map-mark")).toHaveCount(0);
    await expect(page.getByTestId("overlay-legend")).toHaveCount(0);
  } finally {
    await request.post(`/api/projects/${projectId}/archive`, { headers: ORIGIN, data: {} });
  }
});
