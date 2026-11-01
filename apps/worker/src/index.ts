import type { HealthResponse } from "@tishu/shared";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { isFileUpload, writeGuard } from "./auth/guards";
import { scheduled } from "./cron";
import { requireAuth } from "./auth/sessions";
import { describeError } from "./lib/http";
import { join, logout, me } from "./routes/auth";
import { changes } from "./routes/changes";
import { checkins } from "./routes/checkins";
import { devices, pair } from "./routes/devices";
import { files, taskFiles } from "./routes/files";
import { home } from "./routes/home";
import { members } from "./routes/members";
import { notifications } from "./routes/notifications";
import { projects } from "./routes/projects";
import { prompts } from "./routes/prompts";
import { quicksend } from "./routes/quicksend";
import { search } from "./routes/search";
import { tasks } from "./routes/tasks";
import { team } from "./routes/team";
import { templates } from "./routes/templates";
import type { AppEnv } from "./types";

const PUBLIC_PATHS = ["/api/join", "/api/pair", "/api/health"];

// Room for the largest Quick Send clip. File uploads have their own limit, in routes/files.ts.
const MAX_BODY_BYTES = 256 * 1024;

const app = new Hono<AppEnv>();

// People use TishU on shared computers: API answers must never sit in a browser or proxy cache.
app.use("/api/*", async (c, next) => {
  await next();
  c.header("cache-control", "no-store");
  c.header("x-content-type-options", "nosniff");
});
const limitBody = bodyLimit({
  maxSize: MAX_BODY_BYTES,
  onError: (c) => c.json({ error: "too_large" }, 413),
});
app.use("/api/*", (c, next) =>
  isFileUpload(c.req.method, c.req.path) ? next() : limitBody(c, next),
);
app.use("/api/*", writeGuard);
app.use("/api/*", async (c, next) => {
  if (PUBLIC_PATHS.includes(c.req.path) || c.req.path.startsWith("/api/clip/")) return next();
  return requireAuth(c, next);
});

app.get("/api/health", (c) => c.json<HealthResponse>({ ok: true }));
app.route("/api/clip", quicksend);
app.route("/api/join", join);
app.route("/api/me", me);
app.route("/api/logout", logout);
app.route("/api/pair", pair);
app.route("/api/devices", devices);
app.route("/api/changes", changes);
app.route("/api/home", home);
app.route("/api/notifications", notifications);
app.route("/api/team", team);
app.route("/api/members", members);
app.route("/api/projects", projects);
app.route("/api/tasks", taskFiles);
app.route("/api/tasks", tasks);
app.route("/api/files", files);
app.route("/api/search", search);
app.route("/api/prompts", prompts);
app.route("/api/checkins", checkins);
app.route("/api/templates", templates);

app.notFound((c) => c.json({ error: "not_found" }, 404));

app.onError((error, c) => {
  if (error instanceof HTTPException) return error.getResponse();
  console.error("Unhandled error:", describeError(error));
  return c.json({ error: "server_error" }, 500);
});

export default { fetch: app.fetch, scheduled };
