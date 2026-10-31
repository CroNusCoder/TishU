import type { HealthResponse } from "@tishu/shared";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { writeGuard } from "./auth/guards";
import { requireAuth } from "./auth/sessions";
import { join, logout, me } from "./routes/auth";
import { checkins } from "./routes/checkins";
import { devices, pair } from "./routes/devices";
import { members } from "./routes/members";
import { projects } from "./routes/projects";
import { prompts } from "./routes/prompts";
import { quicksend } from "./routes/quicksend";
import { tasks } from "./routes/tasks";
import { team } from "./routes/team";
import type { AppEnv } from "./types";

const PUBLIC_PATHS = ["/api/join", "/api/pair", "/api/health"];

const app = new Hono<AppEnv>();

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
app.route("/api/team", team);
app.route("/api/members", members);
app.route("/api/projects", projects);
app.route("/api/tasks", tasks);
app.route("/api/prompts", prompts);
app.route("/api/checkins", checkins);

app.notFound((c) => c.json({ error: "not_found" }, 404));

app.onError((error, c) => {
  if (error instanceof HTTPException) return error.getResponse();
  console.error(error);
  return c.json({ error: "server_error" }, 500);
});

export default app;
