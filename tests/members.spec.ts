import { expect, test } from "@playwright/test";
import { e2eEmail } from "./helpers";

test.use({ viewport: { width: 1440, height: 1000 } });

test("an owner adds someone by Google email, copies the invite, edits, revokes and restores", async ({
  page,
}) => {
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto("/admin");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Members");
  await expect(page.getByRole("cell", { name: /Asha Rao/ })).toBeVisible();

  const name = `Meghana ${Date.now()}`;
  const email = e2eEmail();
  await page.getByLabel("Full name").fill(name);
  await page.getByLabel("Email", { exact: true }).fill(email.toUpperCase());
  await page.getByLabel("Role").selectOption("member");
  await page.getByRole("button", { name: "AI & Data Science Lab" }).click();
  await page.getByLabel("Access ends (optional)").fill("2099-01-31");
  await page.getByRole("button", { name: "Add member", exact: true }).click();

  const message = page.getByTestId("invite-message");
  await expect(message).toContainText("Kovaan team");
  await expect(message).toContainText(`sign in as ${email}`);
  await expect(message).not.toContainText(/code/i);

  const row = page.getByRole("row", { name: new RegExp(name) });
  await expect(row).toContainText(email);
  await expect(row).toContainText("AI & Data Science Lab");
  await expect(row).toContainText("Ends 31 Jan 2099");
  await expect(row).toContainText("Invited · not signed in yet");
  await page.screenshot({ path: "tmp/admin-1440-invite.png" });

  await row.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("Role").selectOption("lead");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(row).toContainText("Lead");

  // Revoke opens the handover wizard (step 2.12); they hold nothing, so it's one press.
  await row.getByRole("link", { name: "Revoke" }).click();
  await expect(page.getByText("They hold no open work.")).toBeVisible();
  await page.getByRole("button", { name: "Revoke access" }).click();
  await expect(page.getByTestId("handover-done")).toBeVisible();
  await page.getByRole("link", { name: "Back to members" }).click();
  await expect(row).toContainText("Access off");
  await row.getByRole("button", { name: "Restore" }).click();
  await expect(row).toContainText("Invited · not signed in yet");
});

test("the same email twice is refused in plain words", async ({ page }) => {
  await page.goto("/admin");
  await page.getByLabel("Full name").fill("Asha again");
  await page.getByLabel("Email", { exact: true }).fill("asha.rao@example.com");
  await page.getByRole("button", { name: "Add member", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText(
    "Someone in this team already uses that email.",
  );
});

test("the sidebar has no team code, and your own row only offers Edit", async ({ page }) => {
  await page.goto("/admin");
  await expect(page.getByRole("complementary")).toContainText("Kovaan team");
  await expect(page.getByRole("complementary")).not.toContainText("KOVAAN-4821");
  await expect(
    page.getByRole("navigation", { name: "Admin" }).getByRole("link", { name: "Members" }),
  ).toHaveAttribute("aria-current", "page");
  const you = page.getByRole("row", { name: /\(you\)/ });
  await expect(you).toContainText("Everything");
  await expect(you.getByRole("button")).toHaveText(["Edit"]);
});
