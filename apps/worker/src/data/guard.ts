import { createMiddleware } from "hono/factory";
import { apiError } from "../lib/http";
import type { AppEnv } from "../types";

/**
 * Step 5.06: while a team waits out the 30 days before it is deleted, it is closed. Everyone can still see that it is
 * being deleted, sign out, switch to another team and download their own data; the owner can also read everything,
 * export the team and undo. Once the 30 days are up the team is being removed and nobody gets in at all.
 */
const ANYONE = [
  /^\/api\/me$/,
  /^\/api\/logout(\/|$)/,
  /^\/api\/auth\/signout(\/|$)/,
  /^\/api\/teams(\/switch|\/leave)?$/,
  // The export routes check who may export what themselves: a team export stays the owner's.
  /^\/api\/exports(\/|$)/,
];
const OWNER = [/^\/api\/team\/deletion$/];

export const deletionGuard = createMiddleware<AppEnv>(async (c, next) => {
  const { team, member } = c.var.auth;
  if (team.deletionDueAt === null) return next();
  if (team.deletionDueAt <= Date.now()) throw apiError(401, "unauthorized");
  const path = c.req.path;
  if (ANYONE.some((pattern) => pattern.test(path))) return next();
  if (member.role === "owner") {
    if (OWNER.some((pattern) => pattern.test(path))) return next();
    if (c.req.method === "GET" || c.req.method === "HEAD") return next();
  }
  throw apiError(409, "team_deleting");
});
