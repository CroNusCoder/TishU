import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { generateKeyPairSync } from "node:crypto";
import { defineConfig } from "vitest/config";

const vapid = generateKeyPairSync("ec", { namedCurve: "P-256" });
const vapidPublic = vapid.publicKey
  .export({ format: "der", type: "spki" })
  .subarray(-65)
  .toString("base64url");
const vapidPrivate = vapid.privateKey.export({ format: "jwk" }).d ?? "";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
          // Fixed so tests don't depend on .dev.vars, which CI doesn't have.
          CODE_PEPPER: "test-pepper",
          // The real Google path, with its token endpoint mocked in auth-google.test.ts.
          GOOGLE_CLIENT_ID: "test-client.apps.googleusercontent.com",
          GOOGLE_CLIENT_SECRET: "test-secret",
          VAPID_PUBLIC_KEY: vapidPublic,
          VAPID_PRIVATE_KEY: vapidPrivate,
        },
      },
    })),
  ],
  test: {
    include: ["test/**/*.test.ts"],
    setupFiles: ["./test/apply-migrations.ts"],
    // Some tests build a whole busy team or upload 30 files, and can pass the 5 second default when the suite runs in parallel.
    testTimeout: 30_000,
  },
});
