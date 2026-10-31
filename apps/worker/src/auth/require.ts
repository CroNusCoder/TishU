import { createMiddleware } from "hono/factory";
import { apiError } from "../lib/http";
import type { AppEnv } from "../types";

export const requireAdmin = createMiddleware<AppEnv>(async (c, next) => {
  if (c.var.auth.member.role !== "admin") throw apiError(403, "forbidden");
  await next();
});
