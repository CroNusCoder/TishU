import { expect, test } from "@playwright/test";
import { e2eEmail, signIn } from "./helpers";

const ORIGIN = { origin: "http://localhost:5173" };

test("an intern posts, blocked: the admin is told, clears it, and it shows on Home, the feed and the map", async ({
  browser,
  page,
  request,
}) => {
  const options = await request.get("/api/members/options");
  const { projects } = (await options.json()) as { projects: { id: string; name: string }[] };
  const coding = projects.find((p) => p.name === "Coding Lab")?.id;
  const name = `Checkin ${Date.now()}`;
  const created = await request.post("/api/members", {
    headers: ORIGIN,
    data: { email: e2eEmail(), name, role: "member", projectIds: [coding] },
  });
  const { email } = ((await created.json()) as { member: { email: string } }).member;

  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport: { width: 390, height: 844 },
  });
  const intern = await context.newPage();
  await signIn(intern, email);

  // The card on Home, then the form.
  const card = intern.getByRole("link", { name: /Daily check-in/ });
  await expect(card).toContainText(/\d+ of \d+ posted/);
  await intern.evaluate(() => document.fonts.ready);
  await intern.screenshot({ path: "tmp/home-390-checkin.png" });
  await card.click();
  await expect(intern.getByRole("heading", { name: "Daily check-in" })).toBeVisible();
  await expect(intern.getByTestId("not-posted").filter({ hasText: name })).toBeVisible();
  await intern.evaluate(() => document.fonts.ready);
  await intern.screenshot({ path: "tmp/checkin-390-light.png" });

  await intern.getByLabel("What did you get done?").fill("Wrote 10 of 20 MCQs.");
  await intern.getByLabel("Anything blocking you?").fill("Need the upload format.");
  await intern.getByLabel("Plan for tomorrow").fill("Finish the mixed set.");
  await intern.getByRole("button", { name: "Post check-in" }).click();

  await expect(intern.getByText(/Posted at .* shows on Coding Lab in the map/)).toBeVisible();
  const mine = intern.getByTestId("checkin").filter({ hasText: name });
  await expect(mine).toContainText("Wrote 10 of 20 MCQs.");
  await expect(mine).toContainText("Blocked: Need the upload format.");
  await expect(mine).toContainText("Tomorrow: Finish the mixed set.");
  await expect(intern.getByTestId("not-posted").filter({ hasText: name })).toHaveCount(0);

  // Editing: same row, until midnight.
  await intern.getByRole("button", { name: "Edit" }).click();
  await expect(intern.getByLabel("What did you get done?")).toHaveValue("Wrote 10 of 20 MCQs.");
  await intern.getByLabel("What did you get done?").fill("Wrote all 20 MCQs.");
  await intern.getByRole("button", { name: "Save changes" }).click();
  await expect(mine).toContainText("Wrote all 20 MCQs.");
  await expect(intern.getByTestId("checkin").filter({ hasText: name })).toHaveCount(1);

  // The admin hears about it, and Home names who's blocked.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/notifications");
  const alert = page.getByTestId("notification").filter({ hasText: "is blocked on Coding Lab" });
  await expect(alert).toBeVisible();
  await page.goto("/");
  const firstName = name.split(" ")[0];
  await expect(page.getByRole("link", { name: /Daily check-in/ })).toContainText(
    `${firstName} is blocked`,
  );

  // The owner sees it waiting for them on the check-in screen, and clears it.
  await page.goto("/checkin");
  const waiting = page.getByRole("region", { name: "Blocked, waiting for you" });
  await expect(waiting.getByTestId("checkin").filter({ hasText: name })).toContainText(
    "Blocked: Need the upload format.",
  );
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "tmp/checkin-390-flagged.png" });
  await waiting.getByRole("button", { name: `Mark resolved: ${name}` }).click();
  const teamToday = page.getByRole("region", { name: "Team today" });
  await expect(
    teamToday.getByTestId("checkin").filter({ hasText: name }).getByTestId("checkin-blocked"),
  ).toContainText("Resolved by");
  await expect(page.getByRole("button", { name: `Mark resolved: ${name}` })).toHaveCount(0);

  // The intern sees it was resolved, and keeps their words.
  await intern.reload();
  await expect(mine.getByTestId("checkin-blocked")).toContainText("Resolved by");
  await expect(mine).toContainText("Blocked: Need the upload format.");

  // And it shows in the map's side panel for its project, and up the branch.
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto("/map");
  const map = page.getByTestId("project-map");
  await map.getByRole("button", { name: /Coding Lab/ }).click();
  const panel = page.getByRole("complementary", { name: "Coding Lab details" });
  await expect(panel.getByText("Today’s check-ins")).toBeVisible();
  await expect(panel.getByTestId("map-checkin").filter({ hasText: name })).toContainText(
    "Blocked: Need the upload format.",
  );
  await map.getByRole("button", { name: /Contest portal/ }).click();
  await expect(
    page
      .getByRole("complementary", { name: "Contest portal details" })
      .getByText("No check-ins here today."),
  ).toBeVisible();

  await context.close();
});
