import { getCookie } from "hono/cookie";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { apiError } from "../lib/http";
import type { AppEnv } from "../types";
import { OPERATOR_COOKIE } from "../operator/session";
import { SESSION_COOKIE } from "./sessions";

// The Vite dev server proxies to the Worker from a different origin. Only ever trusted when ENVIRONMENT is local.
const LOCAL_DEV_ORIGINS = ["http://localhost:5173", "http://127.0.0.1:5173"];

/** Uploads, to a task or a draft: the request body is the file, with its own type and size checks (routes/files.ts). */
export const isFileUpload = (method: string, path: string) =>
  method === "POST" && /^\/api\/(tasks|captures)\/[^/]+\/files$/.test(path);

/**
 * True when the request comes from the app itself. Browsers always send `Origin` on writes and on WebSocket
 * handshakes. A request without one can only be trusted if it has no cookie to abuse, such as the phone app using a
 * Bearer token.
 */
export function originAllowed(c: Context<AppEnv>) {
  const origin = c.req.header("origin");
  if (origin === undefined) {
    return (
      getCookie(c, SESSION_COOKIE) === undefined && getCookie(c, OPERATOR_COOKIE) === undefined
    );
  }
  return (
    origin === new URL(c.req.url).origin ||
    (c.env.ENVIRONMENT === "local" && LOCAL_DEV_ORIGINS.includes(origin))
  );
}

export const READ_METHODS = ["GET", "HEAD", "OPTIONS"];
const BODY_METHODS = ["POST", "PUT", "PATCH"];

/**
 * Stops other sites writing with a member's cookie. Browsers always send `Origin` on writes. A request without one can
 * only be trusted if it has no cookie to abuse, such as the phone app using a Bearer token.
 */
export const writeGuard = createMiddleware<AppEnv>(async (c, next) => {
  const { method } = c.req;
  if (READ_METHODS.includes(method)) return next();

  if (!originAllowed(c)) throw apiError(403, "bad_origin");

  if (BODY_METHODS.includes(method) && !isFileUpload(method, c.req.path)) {
    const type = c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (type !== "application/json") throw apiError(415, "json_required");
  }

  return next();
});
