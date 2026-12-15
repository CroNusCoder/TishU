import { z } from "zod";
import { describeError } from "../lib/http";
import { log } from "../lib/log";
import { analyticsOn, DAY_MS, type MonitorEnv } from "./config";

/**
 * Step 5.08: the account's use today, from Cloudflare's GraphQL Analytics API. The free plan's limits are for the
 * whole account and reset at 00:00 UTC, so "today" here is the UTC day and every Worker, database and bucket counts.
 * Needs the same two secrets as step 5.07's request counts; without them, or when the API doesn't answer, it returns
 * null and the usage alerts stay as they were.
 */
export interface AccountUsage {
  requests: number;
  d1RowsRead: number;
  d1RowsWritten: number;
  /** Stored bytes over every R2 bucket, from the newest reading of each. */
  r2Bytes: number;
}

const GRAPHQL_URL = "https://api.cloudflare.com/client/v4/graphql";
const TIMEOUT_MS = 5000;

export const USAGE_QUERY = `query TishuUsage($account: string!, $start: Time!, $end: Time!, $day: Date!, $r2Start: Time!) {
  viewer {
    accounts(filter: { accountTag: $account }) {
      workers: workersInvocationsAdaptive(limit: 10000, filter: { datetime_geq: $start, datetime_leq: $end }) {
        sum { requests }
      }
      d1: d1AnalyticsAdaptiveGroups(limit: 10000, filter: { date_geq: $day, date_leq: $day }) {
        sum { rowsRead rowsWritten }
      }
      r2: r2StorageAdaptiveGroups(limit: 10000, filter: { datetime_geq: $r2Start, datetime_leq: $end }, orderBy: [datetime_DESC]) {
        max { payloadSize metadataSize }
        dimensions { bucketName datetime }
      }
    }
  }
}`;

const num = z.coerce.number().catch(0);
const responseSchema = z.object({
  data: z
    .object({
      viewer: z.object({
        accounts: z.array(
          z.object({
            workers: z.array(z.object({ sum: z.object({ requests: num }) })).catch([]),
            d1: z.array(z.object({ sum: z.object({ rowsRead: num, rowsWritten: num }) })).catch([]),
            r2: z
              .array(
                z.object({
                  max: z.object({ payloadSize: num, metadataSize: num }),
                  dimensions: z.object({ bucketName: z.string(), datetime: z.string() }),
                }),
              )
              .catch([]),
          }),
        ),
      }),
    })
    .nullable()
    .optional(),
  errors: z.array(z.unknown()).nullable().optional(),
});

/** The variables for `now`: the UTC day so far, and a day back for storage, which is read hourly. */
export function usageVariables(account: string, now: number) {
  const dayStart = Math.floor(now / DAY_MS) * DAY_MS;
  return {
    account,
    start: new Date(dayStart).toISOString(),
    end: new Date(now).toISOString(),
    day: new Date(dayStart).toISOString().slice(0, 10),
    r2Start: new Date(now - DAY_MS).toISOString(),
  };
}

export function readUsage(body: unknown): AccountUsage | null {
  const parsed = responseSchema.safeParse(body);
  if (!parsed.success || (parsed.data.errors?.length ?? 0) > 0) return null;
  const account = parsed.data.data?.viewer.accounts[0];
  if (!account) return null;
  const newest = new Map<string, { at: string; bytes: number }>();
  for (const row of account.r2) {
    const seen = newest.get(row.dimensions.bucketName);
    if (!seen || row.dimensions.datetime > seen.at) {
      newest.set(row.dimensions.bucketName, {
        at: row.dimensions.datetime,
        bytes: row.max.payloadSize + row.max.metadataSize,
      });
    }
  }
  return {
    requests: account.workers.reduce((total, row) => total + row.sum.requests, 0),
    d1RowsRead: account.d1.reduce((total, row) => total + row.sum.rowsRead, 0),
    d1RowsWritten: account.d1.reduce((total, row) => total + row.sum.rowsWritten, 0),
    r2Bytes: [...newest.values()].reduce((total, row) => total + row.bytes, 0),
  };
}

export async function accountUsage(
  env: MonitorEnv,
  now: number,
  fetchFn: typeof fetch = fetch,
): Promise<AccountUsage | null> {
  if (!analyticsOn(env)) return null;
  try {
    const res = await fetchFn(GRAPHQL_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.ANALYTICS_API_TOKEN?.trim() ?? ""}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        query: USAGE_QUERY,
        variables: usageVariables(env.ANALYTICS_ACCOUNT_ID?.trim() ?? "", now),
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      log.warn("Usage not read", { status: res.status });
      return null;
    }
    const usage = readUsage(await res.json());
    if (!usage) log.warn("Usage not read", { reason: "unexpected_answer" });
    return usage;
  } catch (error) {
    log.warn("Usage not read", { cause: describeError(error as Error) });
    return null;
  }
}
