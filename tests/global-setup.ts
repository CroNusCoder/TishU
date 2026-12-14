import { chromium } from "@playwright/test";
import { signIn } from "./helpers";

export const ADMIN_STATE = "tmp/e2e-admin.json";
// The seed's owner (apps/worker/src/db/seed.ts, SEED_OWNER_EMAIL).
const SEED_OWNER_EMAIL = "owner@example.com";

// Signs in once as the seeded owner, the same way a person does, and saves the session for the tests that need it.
export default async function globalSetup() {
  const browser = await chromium.launch();
  const page = await browser.newPage({ baseURL: "http://localhost:5173" });
  await signIn(page, SEED_OWNER_EMAIL);
  await page.context().storageState({ path: ADMIN_STATE });
  await browser.close();
}
