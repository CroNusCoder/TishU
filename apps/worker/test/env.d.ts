import type { D1Migration } from "@cloudflare/vitest-plugin";

declare global {
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[];
      /** Step 5.02: set in vitest.config.ts; a secret everywhere else. */
      EMAIL_WEBHOOK_SECRET: string;
      /** Step 5.05: the same, for Paddle, and the stand-in API's settings. */
      PADDLE_WEBHOOK_SECRET: string;
      PADDLE_API_KEY: string;
      PADDLE_API_URL: string;
    }
  }
}
