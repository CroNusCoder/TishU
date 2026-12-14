import { config } from "zod";

// @tishu/shared turns off Zod's eval-built parser before its own schemas (packages/shared/src/zod-setup.ts). This
// repeats it for the app's own schemas, so it doesn't depend on which chunk the bundler runs first.
config({ jitless: true });
