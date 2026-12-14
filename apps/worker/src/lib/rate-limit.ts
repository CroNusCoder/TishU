import { createMiddleware } from "hono/factory";
import type { Context } from "hono";
import type { AppEnv } from "../types";

/**
 * Step 1.08 rate limits, on the Workers rate-limiting binding (see wrangler.jsonc `ratelimits`). Counts live in
 * Cloudflare's memory per location, never in KV or D1, so a flood costs no storage writes. They are approximate; the
 * strict, global limits that matter most (Google sign-in callbacks, uploads, search) also keep their D1 counters.
 *
 * - IP_LIMIT: every /api request, by IP. A backstop that also covers requests with a made-up session token.
 * - PUBLIC_LIMIT: unauthenticated routes (sign-in, health, Quick Send), by IP. Stricter.
 * - SESSION_LIMIT: signed-in routes, by session.
 */

/** Seconds until a 60-second window has surely moved on. The binding doesn't say when its window resets. */
export const RETRY_AFTER_SECONDS = 60;

export const clientIp = (c: Context) => c.req.header("cf-connecting-ip") ?? "unknown";

const tooMany = (c: Context) => {
  c.header("retry-after", String(RETRY_AFTER_SECONDS));
  return c.json({ error: "rate_limited" }, 429);
};

async function allowed(limiter: RateLimit, key: string) {
  const { success } = await limiter.limit({ key });
  return success;
}

export const limitByIp = createMiddleware<AppEnv>(async (c, next) => {
  if (!(await allowed(c.env.IP_LIMIT, `ip:${clientIp(c)}`))) return tooMany(c);
  return next();
});

export const limitPublic = createMiddleware<AppEnv>(async (c, next) => {
  if (!(await allowed(c.env.PUBLIC_LIMIT, `public:${clientIp(c)}`))) return tooMany(c);
  return next();
});

/** Runs after requireAuth, so the session is known. */
export const limitBySession = createMiddleware<AppEnv>(async (c, next) => {
  if (!(await allowed(c.env.SESSION_LIMIT, `session:${c.var.auth.sessionId}`))) {
    return tooMany(c);
  }
  return next();
});
