import type { HealthResponse } from "@tishu/shared";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { members } from "./routes/members";
import { quicksend } from "./routes/quicksend";
import type { AppEnv } from "./types";

const app = new Hono<AppEnv>();

app.get("/api/health", (c) => c.json<HealthResponse>({ ok: true }));
app.route("/api/clip", quicksend);
app.route("/api/members", members);

app.notFound((c) => c.json({ error: "not_found" }, 404));

app.onError((error, c) => {
  if (error instanceof HTTPException) return error.getResponse();
  console.error(error);
  return c.json({ error: "server_error" }, 500);
});

export default app;
