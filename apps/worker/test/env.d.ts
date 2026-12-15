import type { D1Migration } from "@cloudflare/vitest-plugin";

declare global {
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[];
      /** Step 5.02: set in vitest.config.ts; a secret everywhere else. */
      EMAIL_WEBHOOK_SECRET: string;
    }
  }
}
