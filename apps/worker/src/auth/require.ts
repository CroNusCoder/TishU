import { isManager } from "@tishu/shared";
import { createMiddleware } from "hono/factory";
import { apiError } from "../lib/http";
import type { AppEnv } from "../types";

/**
 * Owners and admins only. Anyone else gets the same 404 as a page that isn't there, so the API doesn't tell a member
 * which management routes exist (fixed decision: what you can't use looks absent).
 */
export const requireManager = createMiddleware<AppEnv>(async (c, next) => {
  if (!isManager(c.var.auth.member.role)) throw apiError(404, "not_found");
  await next();
});
