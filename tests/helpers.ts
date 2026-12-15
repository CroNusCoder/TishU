import type { BrowserContext, Page } from "@playwright/test";

/**
 * Step 3.08: makes the live socket fail to open, as on a network that blocks WebSockets, so the page falls back to the
 * 30-second change poll. Every other socket (Vite's own, in development) still works.
 */
export async function blockLiveSocket(target: Page | BrowserContext) {
  await target.addInitScript(() => {
    const Real = window.WebSocket;
    window.WebSocket = class extends Real {
      constructor(url: string | URL, protocols?: string | string[]) {
        if (String(url).includes("/api/live")) throw new Error("Blocked for this test");
        super(url, protocols);
      }
    };
  });
}

/** A fresh address for each person a test adds, so reruns against the same database never collide. */
export function e2eEmail() {
  return `e2e-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
}

/**
 * Signs in the way a person does: "Continue with Google", choose an account, and back. Locally there's no real Google:
 * with GOOGLE_CLIENT_ID=fake in .dev.vars (the default) the Worker runs a stand-in account chooser, which it only
 * allows when ENVIRONMENT=local. A first sign-in that joins a team shows the welcome screen; this goes past it.
 */
export async function signIn(page: Page, email: string, { name }: { name?: string } = {}) {
  await page.goto("/signin");
  await chooseGoogleAccount(page, email, { name });
  // Owners, admins and leads open on the map; everyone else on their day (step 1.15).
  await page.waitForURL((url) => ["/", "/map", "/welcome"].includes(url.pathname));
  if (new URL(page.url()).pathname === "/welcome") {
    await page.getByRole("link", { name: "See my tasks" }).click();
    await page.waitForURL((url) => url.pathname === "/");
  }
}

/** From the sign-in screen, through the stand-in for Google's account chooser. Leaves the page wherever it lands. */
export async function chooseGoogleAccount(
  page: Page,
  email: string,
  { name, unverified = false }: { name?: string; unverified?: boolean } = {},
) {
  await page.getByRole("link", { name: /Continue with Google|Use a different account/ }).click();
  await page.getByLabel("Email", { exact: true }).fill(email);
  if (name) await page.getByLabel("Name").fill(name);
  if (unverified) await page.getByLabel("Email not verified").check();
  await page.getByRole("button", { name: "Continue" }).click();
}
