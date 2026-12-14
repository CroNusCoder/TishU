import { config } from "zod";

// Zod's faster object parser is built with `new Function`. The app's CSP refuses that, and Zod's probe for it shows up
// as a CSP violation in the console even though Zod catches it. This must run before any schema is built, so main.tsx
// imports it first.
config({ jitless: true });
