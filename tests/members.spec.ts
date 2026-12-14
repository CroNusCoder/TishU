import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 1000 } });

test("an admin adds a member, sees both codes once, regenerates and revokes", async ({ page }) => {
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto("/admin");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Members");
  await expect(page.getByRole("cell", { name: /Asha Rao/ })).toBeVisible();

  const name = `Meghana ${Date.now()}`;
  await page.getByLabel("Full name").fill(name);
  await page.getByRole("button", { name: "AI & Data Science Lab" }).click();
  await page.getByLabel("Internship ends").fill("2099-01-31");
  await page.getByRole("button", { name: "Generate codes" }).click();

  const code = await page.getByTestId("member-code").textContent();
  expect(code).toMatch(/^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);
  await expect(page.getByTestId("team-code")).toHaveText("KOVAAN-4821");
  const message = page.getByTestId("invite-message");
  await expect(message).toContainText("Team code: KOVAAN-4821");
  await expect(message).toContainText(`Your code: ${code}`);
  await expect(message).toContainText("It works once and expires in 48 hours.");

  const row = page.getByRole("row", { name: new RegExp(name) });
  await expect(row).toContainText("AI & Data Science Lab");
  await expect(row).toContainText("Ends 31 Jan 2099");
  await expect(row).toContainText("Code not used · 48 h left");
  await page.screenshot({ path: "tmp/admin-1440-codes.png" });

  // The code is only in the panel, not the table.
  await expect(row).not.toContainText(code ?? "");

  await row.getByRole("button", { name: "New code" }).click();
  await expect(page.getByTestId("member-code")).not.toHaveText(code ?? "");

  await row.getByRole("button", { name: "Revoke" }).click();
  await expect(row).toContainText("Revoked");
});

test("the admin sidebar shows the team code, and your own row has no buttons", async ({ page }) => {
  await page.goto("/admin");
  await expect(page.getByRole("complementary")).toContainText("KOVAAN-4821");
  await expect(page.getByRole("complementary")).toContainText("Kovaan team");
  await expect(
    page.getByRole("navigation", { name: "Admin" }).getByRole("link", { name: "Members" }),
  ).toHaveAttribute("aria-current", "page");
  const you = page.getByRole("row", { name: /You/ });
  await expect(you).toContainText("Everything");
  await expect(you.getByRole("button")).toHaveCount(0);
});
