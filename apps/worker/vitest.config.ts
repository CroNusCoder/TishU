import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { defineConfig } from "vitest/config";

const vapid = generateKeyPairSync("ec", { namedCurve: "P-256" });
const vapidPublic = vapid.publicKey
  .export({ format: "der", type: "spki" })
  .subarray(-65)
  .toString("base64url");
const vapidPrivate = vapid.privateKey.export({ format: "jwk" }).d ?? "";

/** Step 5.02: the webhook signing secret, shaped like Resend's. test/email.test.ts reads it from the env. */
const EMAIL_WEBHOOK_SECRET = `whsec_${randomBytes(24).toString("base64")}`;
/** Step 5.05: Paddle's endpoint secret, shaped like its own. test/billing.test.ts reads it from the env. */
const PADDLE_WEBHOOK_SECRET = `pdl_ntfset_${randomBytes(24).toString("hex")}`;

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        // Staging and production numbers for the public and session limits, so the tests show the real limits
        // trip (wrangler.jsonc). The per-address cap is higher here so a session test can run from one address.
        ratelimits: {
          IP_LIMIT: { namespace_id: "1001", simple: { limit: 5000, period: 60 } },
          PUBLIC_LIMIT: { namespace_id: "1002", simple: { limit: 30, period: 60 } },
          SESSION_LIMIT: { namespace_id: "1003", simple: { limit: 300, period: 60 } },
          OAUTH_LIMIT: { namespace_id: "1004", simple: { limit: 300, period: 60 } },
          CONNECTOR_LIMIT: { namespace_id: "1005", simple: { limit: 120, period: 60 } },
        },
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
          // Gate E: refuse any db.batch that selects two columns with the same name (src/db/client.ts).
          DB_BATCH_CHECK: "1",
          // Fixed so tests don't depend on .dev.vars, which CI doesn't have.
          // The real Google path, with its token endpoint mocked in auth-google.test.ts.
          GOOGLE_CLIENT_ID: "test-client.apps.googleusercontent.com",
          GOOGLE_CLIENT_SECRET: "test-secret",
          // Step 5.03: the real Microsoft path, with its token endpoint mocked in auth-microsoft.test.ts.
          MICROSOFT_CLIENT_ID: "11111111-2222-4333-8444-555555555555",
          MICROSOFT_CLIENT_SECRET: "test-ms-secret",
          VAPID_PUBLIC_KEY: vapidPublic,
          VAPID_PRIVATE_KEY: vapidPrivate,
          FILES_SIGNING_KEY: randomBytes(32).toString("base64url"),
          // Step 4.01: AI on, against a stand-in address that test/ai.test.ts answers with a mocked fetch.
          AI_ENABLED: "true",
          ANTHROPIC_API_KEY: "test-anthropic-key-not-real",
          AI_BASE_URL: "https://anthropic.test",
          // Step 5.01: the stricter setting staging and production start with. test/teams.test.ts covers "open" too.
          TEAM_CREATION: "waitlist",
          // Step 5.04: limits on, as in staging and production. test/plans.test.ts covers the local switch.
          PLAN_LIMITS: "on",
          // Step 5.02: email on, against a stand-in address that test/email.test.ts answers with a mocked fetch.
          EMAIL_PROVIDER: "resend",
          EMAIL_API_KEY: "re_test_not_real",
          EMAIL_API_URL: "https://resend.test",
          EMAIL_FROM: "TishU <hello@tishu.test>",
          APP_ORIGIN: "https://app.tishu.test",
          EMAIL_WEBHOOK_SECRET: EMAIL_WEBHOOK_SECRET,
          // Step 5.05: billing on in Paddle's test mode, against a stand-in API that test/billing.test.ts mocks.
          BILLING_PROVIDER: "paddle",
          PADDLE_ENV: "sandbox",
          PADDLE_API_URL: "https://paddle.test",
          PADDLE_API_KEY: "pdl_sdbx_apikey_not_real",
          PADDLE_WEBHOOK_SECRET: PADDLE_WEBHOOK_SECRET,
          PADDLE_CLIENT_TOKEN: "test_0123456789abcdef0123456789a",
          PADDLE_PRICE_TEAM: "pri_01jteamplan0000000000000000",
          BILLING_PAY_ORIGIN: "https://pay.tishu.test",
          // Step 5.07: the operator console, for two addresses (one written in mixed case on purpose).
          OPERATOR_EMAILS: "operator@tishu.test, Second.Op@tishu.test",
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
