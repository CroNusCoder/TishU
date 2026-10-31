import { defineConfig, devices } from "@playwright/test";

// Runs after a staging deploy against the real site: `SMOKE_URL=https://... playwright test --config ...`.
const baseURL = process.env.SMOKE_URL;
if (!baseURL) throw new Error("Set SMOKE_URL to the deployed site.");

export default defineConfig({
  testDir: "./tests/smoke",
  retries: 1,
  workers: 1,
  use: { baseURL, ...devices["Desktop Chrome"] },
});
