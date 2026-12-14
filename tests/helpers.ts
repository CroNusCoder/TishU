import type { Page } from "@playwright/test";

/** A fresh address for each person a test adds, so reruns against the same database never collide. */
export function e2eEmail() {
  return `e2e-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
}

/**
 * Signs in on /signin with an email on the invite list, the way a person does until step 1.06 brings Google. The
 * Worker accepts it only when ENVIRONMENT=local, which is what `pnpm dev` runs.
 */
export async function signIn(page: Page, email: string) {
  await page.goto("/signin");
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((url) => url.pathname === "/");
}
