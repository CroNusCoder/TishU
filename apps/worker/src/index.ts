import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { isFileUpload, writeGuard } from "./auth/guards";
import { scheduled } from "./cron";
import { requireAuth } from "./auth/sessions";
import { errorMessage } from "./lib/errors";
import { filesHost } from "./files-host";
import { isFilesHost } from "./files-link";
import { isPayHost } from "./billing/config";
import { payPage } from "./billing/pay-page";
import { describeError } from "./lib/http";
import { withPageHeaders } from "./page-headers";
import { log, newRequestId, withRequestId } from "./lib/log";
import { limitByIp, limitBySession, limitPublic } from "./lib/rate-limit";
import { readOnlyGuard } from "./lib/read-only";
import { logout, me, signOut } from "./routes/auth";
import { google } from "./routes/google";
import { microsoft } from "./routes/microsoft";
import { signIn } from "./routes/sign-in";
import { changes } from "./routes/changes";
import { live } from "./routes/live";
import { announceChanges } from "./live/announce";
import { certificates, findPortfolio, portfolio, publicPages } from "./routes/certificates";
import { sharedBranch, shareLinkRoutes } from "./routes/share-links";
import { gallery, galleryList, galleryReport, galleryTemplate } from "./routes/gallery";
import { applyToOpening, hiring, publicOpening } from "./routes/hiring";
import { trial } from "./routes/trial";
import { handover } from "./routes/handover";
import { decisionRoutes } from "./routes/decisions";
import { shippedRoutes } from "./routes/shipped";
import { goalRoutes } from "./routes/goals";
import { weeklyReviewRoutes } from "./routes/weekly-reviews";
import { getDb } from "./db/client";
import { availability } from "./routes/availability";
import { checkins } from "./routes/checkins";
import { devices } from "./routes/devices";
import { files, taskFiles } from "./routes/files";
import { captureRoutes } from "./routes/captures";
import { risk } from "./routes/risk";
import { updateRoutes } from "./routes/updates";
import { home } from "./routes/home";
import { palette } from "./routes/palette";
import { viewRoutes } from "./routes/views";
import { members } from "./routes/members";
import { notifications } from "./routes/notifications";
import { projects } from "./routes/projects";
import { guides } from "./routes/guides";
import { prompts } from "./routes/prompts";
import { quicksend } from "./routes/quicksend";
import { search } from "./routes/search";
import { tasks } from "./routes/tasks";
import { team } from "./routes/team";
import { ai } from "./routes/ai";
import { skillRoutes } from "./routes/skills";
import { templates } from "./routes/templates";
import { waitlist } from "./routes/waitlist";
import { email, isEmailPublic } from "./routes/email";
import { billing, isBillingPublic } from "./routes/billing";
import { setup } from "./routes/setup";
import { teamRoutes } from "./routes/teams";
import { exportRoutes, memberErase, teamDeletion } from "./routes/data";
import { deletionGuard } from "./data/guard";
import { suspensionGuard } from "./lib/suspension";
import { countRequest } from "./operator/requests";
import { operator } from "./routes/operator";
import { health, status } from "./routes/status";
import { recordServerError } from "./monitor/counts";
import { handleMcp } from "./connector/mcp";
import {
  authorizationServerMetadata,
  connectedApps,
  consent,
  limitOAuth,
  oauth,
  protectedResourceMetadata,
} from "./connector/oauth";
import type { AppEnv } from "./types";

// Sign-in itself (/api/auth/*) can't need a session. Everything else under /api does, apart from these.
const PUBLIC_PATHS = ["/api/health", "/api/status", "/api/waitlist"];

// Step 3.01: the OAuth endpoints Claude calls from its servers. They never read a cookie, take form bodies and have
// their own rate limit (connector/oauth.ts), so the origin, JSON and public-limit checks don't apply.
// Called by Claude's servers, not the browser: no cookies, form bodies, and their own limit inside (OAUTH_LIMIT).
const isOAuth = (path: string) => path.startsWith("/api/oauth/");

// Room for the largest Quick Send clip. File uploads have their own limit, in routes/files.ts.
const MAX_BODY_BYTES = 256 * 1024;

const app = new Hono<AppEnv>();

// Step 1.04: every request gets an id. It is on every API response as `x-request-id`, on every log line, and in
// every error reply, so a person can quote it and the logs show what happened.
app.use("*", async (c, next) => {
  const requestId = newRequestId();
  c.set("requestId", requestId);
  await withRequestId(requestId, next);
  await addErrorDetails(c.res, requestId).then((res) => {
    if (res) c.res = res;
  });
  c.header("x-request-id", requestId);
  // Step 5.08: every server error is counted for the monitor's alert. The health check's own 503 isn't an error of
  // the app: it's the answer to "is something down?".
  if (c.res.status >= 500 && c.req.path !== "/api/health") {
    const counted = recordServerError(getDb(c.env), Date.now());
    try {
      c.executionCtx.waitUntil(counted);
    } catch {
      // No execution context (a test calling the app directly): the count still runs, just unawaited.
    }
  }
});

/** Error replies say what went wrong in plain words and carry the request id: `{ error, message, requestId }`. */
async function addErrorDetails(res: Response, requestId: string): Promise<Response | null> {
  if (res.status < 400 || !res.headers.get("content-type")?.includes("application/json"))
    return null;
  const body: unknown = await res
    .clone()
    .json()
    .catch(() => null);
  if (typeof body !== "object" || body === null || !("error" in body)) return null;
  const code = String(body.error);
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  return new Response(JSON.stringify({ ...body, message: errorMessage(code), requestId }), {
    status: res.status,
    headers,
  });
}

// People use TishU on shared computers: API answers must never sit in a browser or proxy cache. API answers are data,
// never pages, so their CSP allows nothing at all. Pages get theirs from apps/web/public/_headers.
app.use("/api/*", async (c, next) => {
  await next();
  c.header("cache-control", "no-store");
  c.header("x-content-type-options", "nosniff");
  // A route may set a stricter one of its own (file downloads add `sandbox`).
  if (!c.res.headers.has("content-security-policy")) {
    c.header("content-security-policy", "default-src 'none'; frame-ancestors 'none'");
  }
  c.header("referrer-policy", "no-referrer");
  c.header("x-frame-options", "DENY");
  if (c.env.ENVIRONMENT !== "local") {
    c.header("strict-transport-security", "max-age=31536000");
  }
});
// Before anything that reads the body or the database.
app.use("/api/*", limitByIp);
const limitBody = bodyLimit({
  maxSize: MAX_BODY_BYTES,
  onError: (c) => c.json({ error: "too_large" }, 413),
});
app.use("/api/*", (c, next) =>
  isFileUpload(c.req.method, c.req.path) ? next() : limitBody(c, next),
);
// Step 5.02: mail apps and the email service post to these, with no Origin and not always JSON. A token or a signature
// is their proof instead.
app.use("/api/*", (c, next) =>
  isOAuth(c.req.path) || isEmailPublic(c.req.path) || isBillingPublic(c.req.path)
    ? next()
    : writeGuard(c, next),
);
// After the origin check, before the session check: nothing is written while the app is read-only.
app.use("/api/*", readOnlyGuard);
const isPublic = (path: string) =>
  PUBLIC_PATHS.includes(path) ||
  isOAuth(path) ||
  path.startsWith("/api/auth/") ||
  // Step 5.01: needs the setup grant, which only routes/setup.ts reads.
  path === "/api/setup" ||
  path.startsWith("/api/setup/") ||
  // Step 5.12: needs the trial pass, which only routes/trial.ts reads.
  path === "/api/trial" ||
  path.startsWith("/api/trial/") ||
  path.startsWith("/api/clip/") ||
  isEmailPublic(path) ||
  isBillingPublic(path) ||
  path.startsWith("/api/public/");
// Step 5.07: the operator console has its own session and its own checks (operator/session.ts), and no team.
const isOperator = (path: string) => path === "/api/operator" || path.startsWith("/api/operator/");
// Routes that run without a team session.
const noTeamSession = (path: string) => isOAuth(path) || isPublic(path) || isOperator(path);
app.use("/api/*", (c, next) =>
  isOAuth(c.req.path) || isOperator(c.req.path)
    ? next()
    : isPublic(c.req.path)
      ? limitPublic(c, next)
      : requireAuth(c, next),
);
app.use("/api/*", (c, next) => (noTeamSession(c.req.path) ? next() : limitBySession(c, next)));
// Step 5.07: one data point per signed-in request, for the operator's request counts.
app.use("/api/*", (c, next) => (noTeamSession(c.req.path) ? next() : countRequest(c, next)));
// Step 5.06: a team waiting to be deleted is closed to everyone but its owner.
app.use("/api/*", (c, next) => (noTeamSession(c.req.path) ? next() : deletionGuard(c, next)));
// Step 5.07: a team the operator suspended is read-only.
app.use("/api/*", (c, next) => (noTeamSession(c.req.path) ? next() : suspensionGuard(c, next)));
// Step 3.08: after a successful signed-in write, the team's live room tells every open tab to look again.
app.use("/api/*", announceChanges);

app.get("/api/health", health);
app.get("/api/status", status);
app.route("/api/clip", quicksend);
app.route("/api/auth/google", google);
app.route("/api/auth/microsoft", microsoft);
app.route("/api/auth", signIn);
app.route("/api/auth/signout", signOut);
app.route("/api/me", me);
app.route("/api/logout", logout);
app.route("/api/devices", devices);
app.route("/api/changes", changes);
app.route("/api/live", live);
app.route("/api/home", home);
app.route("/api/risk", risk);
app.route("/api/updates", updateRoutes);
app.route("/api/notifications", notifications);
app.route("/api/team/deletion", teamDeletion);
app.route("/api/team", team);
app.route("/api/exports", exportRoutes);
app.route("/api/teams", teamRoutes);
app.route("/api/setup", setup);
app.route("/api/ai", ai);
app.route("/api/members", memberErase);
app.route("/api/members", members);
app.route("/api/projects", projects);
app.route("/api/tasks", taskFiles);
app.route("/api/tasks", tasks);
app.route("/api/files", files);
app.route("/api/search", search);
app.route("/api/prompts", prompts);
app.route("/api/guides", guides);
app.route("/api/checkins", checkins);
app.route("/api/availability", availability);
app.route("/api/templates", templates);
app.route("/api/skills", skillRoutes);
app.route("/api/certificates", certificates);
app.route("/api/handover", handover);
app.route("/api/portfolio", portfolio);
app.get("/api/public/share/:token", sharedBranch);
// Step 5.11: the public template gallery. Only approved templates, rate limited, indexable.
app.get("/api/public/gallery", galleryList);
app.get("/api/public/gallery/:publicId", galleryTemplate);
app.post("/api/public/gallery/:publicId/report", galleryReport);
// Step 5.12: an opening's public page and form. Rate limited twice and with a honeypot.
app.get("/api/public/openings/:publicId", publicOpening);
app.post("/api/public/openings/:publicId/apply", applyToOpening);
app.route("/api/public", publicPages);
app.route("/api/share-links", shareLinkRoutes);
app.route("/api/gallery", gallery);
app.route("/api/hiring", hiring);
app.route("/api/trial", trial);
app.route("/api/waitlist", waitlist);
app.route("/api/email", email);
app.route("/api/billing", billing);
app.route("/api/oauth", oauth);
app.route("/api/connector/consent", consent);
app.route("/api/connector/apps", connectedApps);
app.route("/api/goals", goalRoutes);
app.route("/api/decisions", decisionRoutes);
app.route("/api/shipped", shippedRoutes);
app.route("/api/reviews", weeklyReviewRoutes);
app.route("/api/captures", captureRoutes);
app.route("/api/palette", palette);
app.route("/api/views", viewRoutes);
app.route("/api/operator", operator);

// Step 3.01: discovery documents and the MCP endpoint. Outside /api, so the session middleware never sees them.
const discovery = (body: object) => (c: Context) => {
  c.header("access-control-allow-origin", "*");
  c.header("cache-control", "public, max-age=3600");
  return c.json(body);
};
app.use("/.well-known/oauth-*", limitOAuth);
app.get("/.well-known/oauth-protected-resource", (c) => discovery(protectedResourceMetadata(c))(c));
app.get("/.well-known/oauth-protected-resource/mcp", (c) =>
  discovery(protectedResourceMetadata(c))(c),
);
app.get("/.well-known/oauth-authorization-server", (c) =>
  discovery(authorizationServerMetadata(c))(c),
);
app.on(["GET", "POST", "DELETE", "OPTIONS", "PUT", "PATCH"], "/mcp", async (c) => {
  let ctx: typeof c.executionCtx | undefined;
  try {
    ctx = c.executionCtx;
  } catch {
    ctx = undefined;
  }
  const res = await handleMcp(c, (request, env) => app.fetch(request, env, ctx));
  c.res = res;
  c.header("cache-control", "no-store");
  c.header("x-content-type-options", "nosniff");
  return c.res;
});

app.notFound((c) => c.json({ error: "not_found" }, 404));

app.onError((error, c) => {
  if (error instanceof HTTPException) return error.getResponse();
  log.error("Unhandled error", {
    route: `${c.req.method} ${c.req.routePath}`,
    cause: describeError(error),
  });
  return c.json({ error: "server_error" }, 500);
});

// Named so the security gate test can list every route (test/routes.test.ts).
export { app };
export { PushBatches } from "./push-batches";
export { TeamLive } from "./live/team-live";

/**
 * Every request reaches the Worker first (wrangler.jsonc). The files hostname gets only signed file links; the app's
 * hostname never serves file bytes (its /f/ paths are a 404), keeps /api for the API and hands the rest to the
 * built web app.
 */
export async function route(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  if (isFilesHost(url, env)) return filesHost.fetch(request, env, ctx);
  // Step 5.05: the checkout page's own hostname serves that page and nothing else.
  if (isPayHost(url, env)) return payPage(request, env);
  // Anything that looks like the API, in any case or with doubled slashes, goes to the API and gets its 404s,
  // never the web app's index page.
  if (/^\/+api(\/|$)/i.test(url.pathname)) return app.fetch(request, env, ctx);
  if (url.pathname === "/mcp" || url.pathname.startsWith("/.well-known/oauth-")) {
    return app.fetch(request, env, ctx);
  }
  // Step 3.09: the share target. The service worker answers it in an installed app; if a share ever gets past it
  // (an update half done), the page asks for the share again. The body isn't read, so this costs nothing.
  if (request.method === "POST" && url.pathname === "/capture") {
    return withPageHeaders(
      new Response(null, { status: 303, headers: { location: "/capture?retry=1" } }),
      env.ENVIRONMENT === "local",
    );
  }
  if (url.pathname === "/f" || url.pathname.startsWith("/f/")) {
    return withPageHeaders(new Response("Not found", { status: 404 }), env.ENVIRONMENT === "local");
  }
  const page = withPageHeaders(await env.ASSETS.fetch(request), env.ENVIRONMENT === "local");
  return (await keepOutOfSearch(url, env, request)) ? withRobotsNoindex(page) : page;
}

/**
 * Step 2.11: verify pages are never indexed, and a portfolio only when its owner allows it. The page itself also says
 * so, but search engines read this header without running the app. Step 5.02: nor are unsubscribe links.
 * Step 5.10: nor are share links.
 */
async function keepOutOfSearch(url: URL, env: Env, request: Request) {
  // Step 5.10: nor are share links.
  if (
    url.pathname.startsWith("/verify/") ||
    url.pathname.startsWith("/unsubscribe/") ||
    url.pathname.startsWith("/s/") ||
    // Step 5.12: an opening is shared by its link, and an applicant's trial page is theirs alone.
    url.pathname.startsWith("/jobs/") ||
    url.pathname === "/trial"
  ) {
    return true;
  }
  const portfolio = /^\/p\/([^/]+)\/?$/.exec(url.pathname);
  if (!portfolio) return false;
  // Gate C: the lookup reads the database for a signed-out visitor, so it shares the public limit. Past it, the page
  // still loads, just marked noindex without asking the database.
  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  if (!(await env.PUBLIC_LIMIT.limit({ key: `public:${ip}` })).success) return true;
  let handle: string;
  try {
    handle = decodeURIComponent(portfolio[1] ?? "");
  } catch {
    return true;
  }
  const owner = await findPortfolio(getDb(env), handle).catch(() => null);
  return owner?.indexable !== true;
}

function withRobotsNoindex(res: Response) {
  const headers = new Headers(res.headers);
  headers.set("X-Robots-Tag", "noindex");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

export default { fetch: route, scheduled } satisfies ExportedHandler<Env>;
