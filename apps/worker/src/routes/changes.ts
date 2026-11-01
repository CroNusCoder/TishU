import { type ChangesResponse, changesQuerySchema } from "@tishu/shared";
import { Hono } from "hono";
import { parseQuery } from "../lib/http";
import type { AppEnv } from "../types";

export const changes = new Hono<AppEnv>();

// Every open screen calls this every 30 seconds, so it must stay cheap. The session check has already read the team's
// row, so this makes no query of its own.
changes.get("/", (c) => {
  const { since } = parseQuery(c, changesQuerySchema);
  return c.json<ChangesResponse>({
    // `>=` so a write in the same millisecond as the last poll is never missed. At worst it costs one extra refetch.
    changed: since !== undefined && c.var.auth.team.changedAt >= since,
    now: Date.now(),
  });
});
