import { createMiddleware } from "hono/factory";
import { describeError } from "../lib/http";
import { log } from "../lib/log";
import type { AppEnv } from "../types";
import type { OperatorEnv } from "./config";

/**
 * Step 5.07: request volume per team, for the operator console. Each signed-in API request adds one data point to the
 * `REQUEST_COUNTS` Workers Analytics Engine dataset: the team's id and nothing else. Writing one costs no storage write
 * and doesn't wait. Where the binding isn't there (locally, in tests) nothing is counted and the console says so.
 */
export const countRequest = createMiddleware<AppEnv>(async (c, next) => {
  const dataset = c.env.REQUEST_COUNTS;
  if (dataset) {
    try {
      dataset.writeDataPoint({ indexes: [c.var.auth.team.id], doubles: [1] });
    } catch (error) {
      // Counting must never stop the request it counts.
      log.warn("Request count not written", { cause: describeError(error as Error) });
    }
  }
  await next();
});

const SQL_URL = (account: string) =>
  `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}/analytics_engine/sql`;
const TEAM_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const READ_TIMEOUT_MS = 3000;

/** Whether this deployment can read request counts back. */
export function requestCountsOn(env: Env) {
  const own = env as OperatorEnv;
  return Boolean(env.REQUEST_COUNTS && own.ANALYTICS_ACCOUNT_ID && own.ANALYTICS_API_TOKEN);
}

/** The dataset this deployment writes to, as named in wrangler.jsonc. */
export const requestDataset = (env: Env) => `tishu_requests_${env.ENVIRONMENT}`;

/**
 * Requests over the last 7 days for these teams. Null when counts aren't set up or the analytics API didn't answer:
 * the console shows a dash, and nothing else on the page waits for it for more than a few seconds.
 */
export async function requestsLast7Days(
  env: Env,
  teamIds: string[],
): Promise<Map<string, number> | null> {
  if (!requestCountsOn(env)) return null;
  const own = env as OperatorEnv;
  // Ids go into the SQL text, so only well-formed ULIDs ever do.
  const ids = teamIds.filter((id) => TEAM_ID.test(id));
  const counts = new Map<string, number>(ids.map((id) => [id, 0]));
  if (ids.length === 0) return counts;
  const sql = `SELECT index1 AS team, SUM(_sample_interval) AS requests FROM ${requestDataset(env)}
WHERE timestamp > NOW() - INTERVAL '7' DAY AND index1 IN (${ids.map((id) => `'${id}'`).join(",")})
GROUP BY team FORMAT JSON`;
  try {
    const res = await fetch(SQL_URL(own.ANALYTICS_ACCOUNT_ID ?? ""), {
      method: "POST",
      headers: { authorization: `Bearer ${own.ANALYTICS_API_TOKEN ?? ""}` },
      body: sql,
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    });
    if (!res.ok) {
      log.warn("Request counts unavailable", { status: res.status });
      return null;
    }
    const body = (await res.json()) as { data?: { team?: unknown; requests?: unknown }[] };
    for (const row of body.data ?? []) {
      const n = Number(row.requests);
      if (typeof row.team === "string" && counts.has(row.team) && Number.isFinite(n)) {
        counts.set(row.team, Math.max(0, Math.round(n)));
      }
    }
    return counts;
  } catch (error) {
    log.warn("Request counts unavailable", { cause: describeError(error as Error) });
    return null;
  }
}
