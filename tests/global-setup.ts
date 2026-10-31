import { readFileSync } from "node:fs";
import { chromium } from "@playwright/test";

export const ADMIN_STATE = "tmp/e2e-admin.json";

// Joins once as the seeded admin, the same way a person does, and saves the session for the tests that need it.
export default async function globalSetup() {
  const code = readFileSync("apps/worker/.wrangler/seed-admin-code.txt", "utf8");
  const browser = await chromium.launch();
  const page = await browser.newPage({ baseURL: "http://localhost:5173" });
  await page.goto("/join");
  await page.getByLabel("Team code").fill("KOVAAN-4821");
  await page.getByLabel("Your member code").fill(code);
  await page.getByRole("button", { name: "Join team" }).click();
  await page.getByRole("heading", { name: /You’re in/ }).waitFor();
  await page.context().storageState({ path: ADMIN_STATE });
  await browser.close();
}
