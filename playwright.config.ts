import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  testIgnore: "smoke/**",
  globalSetup: "./tests/global-setup.ts",
  fullyParallel: false,
  workers: 1,
  use: {
    // A click or fill that can't find its target fails here, naming the step, instead of using up the whole test.
    actionTimeout: 10_000,
    navigationTimeout: 15_000,
    baseURL: "http://localhost:5173",
    storageState: "tmp/e2e-admin.json",
    ...devices["Desktop Chrome"],
  },
  webServer: {
    command: "pnpm dev",
    url: "http://localhost:5173",
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
