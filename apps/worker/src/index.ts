import type { HealthResponse } from "@tishu/shared";
import { Hono } from "hono";
import { quicksend } from "./routes/quicksend";

const app = new Hono<{ Bindings: Env }>();

app.get("/api/health", (c) => c.json<HealthResponse>({ ok: true }));
app.route("/api/clip", quicksend);

app.notFound((c) => c.json({ error: "not_found" }, 404));

export default app;
