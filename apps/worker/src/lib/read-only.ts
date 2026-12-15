import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../types";

// Step 2.14: a switch that takes the app read-only, for an incident or while a restore is being checked. Turn it on
// with `wrangler secret put READ_ONLY` (value 1) and off with `wrangler secret delete READ_ONLY`; both take effect
// in seconds with no deploy (docs/runbook.md). People can still sign in, look at everything and sign out.

const READ_METHODS = ["GET", "HEAD", "OPTIONS"];
// Signing out here, or everywhere, is how someone protects their account, so it never waits.
const STILL_ALLOWED = ["/api/logout/all", "/api/operator/signout"];

export const isReadOnly = (env: Env) => (env as Env & { READ_ONLY?: string }).READ_ONLY === "1";

export const readOnlyGuard = createMiddleware<AppEnv>(async (c, next) => {
  if (!isReadOnly(c.env) || READ_METHODS.includes(c.req.method)) return next();
  const path = c.req.path;
  if (STILL_ALLOWED.includes(path) || path.startsWith("/api/auth/")) return next();
  return c.json({ error: "read_only" }, 503, { "retry-after": "600" });
});
