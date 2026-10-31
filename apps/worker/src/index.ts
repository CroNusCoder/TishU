import type { HealthResponse } from "@tishu/shared";
import { Hono } from "hono";

const app = new Hono<{ Bindings: Env }>();

app.get("/api/health", (c) => c.json<HealthResponse>({ ok: true }));

app.notFound((c) => c.json({ error: "Not found" }, 404));

export default app;
