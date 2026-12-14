import { config } from "zod";

// Zod's faster object parser is built with `new Function`. The web app's CSP refuses that, and Zod's first check for it
// shows up as a CSP violation even though Zod catches it. Workers refuse it too, so Zod already skips it there. Zod makes
// that check when a schema is built, so this has to run before any schema in this package: index.ts imports it first.
// It lives here, not in the web app, because the bundler can put these schemas in a chunk that runs before the app's
// own entry file.
config({ jitless: true });
