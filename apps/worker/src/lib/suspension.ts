import { createMiddleware } from "hono/factory";
import { READ_METHODS } from "../auth/guards";
import { apiError } from "./http";
import type { AppEnv } from "../types";

/**
 * Step 5.07: a team the operator suspended is read-only. Everyone can still sign in, look at everything, download
 * their data, ask for the team to be deleted, and look after their own account (preferences, devices, notifications,
 * signing out). Nothing that the rest of the team would see changes until the operator restores the team. The app shows
 * a banner meanwhile.
 */
const STILL_ALLOWED = [
  /^\/api\/me\/preferences$/,
  /^\/api\/logout(\/|$)/,
  /^\/api\/auth\/signout(\/|$)/,
  /^\/api\/teams(\/switch|\/leave)?$/,
  /^\/api\/exports(\/|$)/,
  // Asking for the team to be deleted, or taking that back, is the owner's right whatever its state.
  /^\/api\/team\/deletion(\/|$)/,
  /^\/api\/devices(\/|$)/,
  /^\/api\/notifications(\/|$)/,
];

export const suspensionGuard = createMiddleware<AppEnv>(async (c, next) => {
  if (c.var.auth.team.suspendedAt === null || READ_METHODS.includes(c.req.method)) return next();
  if (STILL_ALLOWED.some((pattern) => pattern.test(c.req.path))) return next();
  throw apiError(403, "team_suspended");
});
