import {
  ALERT_NAMES,
  healthResponseSchema,
  STATUS_NOTE_MAX,
  statusResponseSchema,
} from "@tishu/shared";
import { env } from "cloudflare:workers";
import { eq, like } from "drizzle-orm";
import { ulid } from "ulid";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lastCronRun, runScheduled } from "../src/cron";
import { app } from "../src/index";
import {
  aiUsage,
  attachments,
  cronRuns,
  emailLog,
  monitorAlerts,
  monitorCounts,
  statusNote,
  tasks,
  teams,
} from "../src/db/schema";
import { mailerFor } from "../src/email/send";
import { alertText, RUNBOOK_ANCHORS } from "../src/monitor/alerts";
import { checkCronGap, checkDatabaseSize, databaseBytes } from "../src/monitor/checks";
import { BUCKET_MS, HOUR_MS, PLAN_LIMITS } from "../src/monitor/config";
import { recordServerError, serverErrorsSince } from "../src/monitor/counts";
import { type MonitorInput, runMonitor } from "../src/monitor/run";
import { readUsage, USAGE_QUERY, usageVariables } from "../src/monitor/usage";
import { call, db, errorBody, makeTeam, randomIp } from "./helpers";
import { googleSignIn } from "./google";

const WEBHOOK = "https://hooks.tishu.test/alerts";
const NOW = Date.UTC(2026, 11, 15, 10, 2, 30);

type MonitorEnv = MonitorInput["env"];

/** The monitor's settings on top of the test env, with alerts going to a webhook the test watches. */
const monitorEnv = (extra: Partial<MonitorEnv> = {}): MonitorEnv => ({
  ...env,
  ALERT_WEBHOOK_URL: WEBHOOK,
  ...extra,
});

interface Posted {
  url: string;
  body: string;
  headers: Headers;
}

/** A fetch that records every call and answers the analytics API with `usage` (or fails when it's null). */
function fakeFetch(usage: Record<string, number> | null = null) {
  const posted: Posted[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    posted.push({ url, body: String(init?.body ?? ""), headers: new Headers(init?.headers) });
    if (url.startsWith("https://api.cloudflare.com/")) {
      if (!usage) return new Response("nope", { status: 500 });
      return Response.json(graphqlAnswer(usage));
    }
    return new Response("ok");
  }) as typeof fetch;
  const alerts = () =>
    posted
      .filter((p) => p.url === WEBHOOK)
      .map((p) => (JSON.parse(p.body) as { text: string }).text);
  return { fetchFn, posted, alerts };
}

function graphqlAnswer(usage: Record<string, number>) {
  return {
    data: {
      viewer: {
        accounts: [
          {
            workers: [{ sum: { requests: usage.requests ?? 0 } }],
            d1: [{ sum: { rowsRead: usage.rowsRead ?? 0, rowsWritten: usage.rowsWritten ?? 0 } }],
            r2: [
              {
                max: { payloadSize: usage.r2 ?? 0, metadataSize: 0 },
                dimensions: {
                  bucketName: "tishu-files-production",
                  datetime: "2026-12-15T09:00:00Z",
                },
              },
              // An older reading of the same bucket doesn't count twice.
              {
                max: { payloadSize: 999, metadataSize: 0 },
                dimensions: {
                  bucketName: "tishu-files-production",
                  datetime: "2026-12-15T08:00:00Z",
                },
              },
            ],
          },
        ],
      },
    },
    errors: null,
  };
}

const run = (
  now: number,
  options: { env?: MonitorEnv; previousRun?: number | null; fetchFn?: typeof fetch } = {},
) =>
  runMonitor(
    {
      db: db(),
      env: options.env ?? monitorEnv(),
      mailer: null,
      previousRun: options.previousRun === undefined ? now - 5 * 60_000 : options.previousRun,
      // Never the real network: a webhook alert goes to a fake that answers ok.
      fetchFn: options.fetchFn ?? fakeFetch().fetchFn,
    },
    now,
  );

/** Lets the hourly checks run again on the next call. */
const resetSlowChecks = () => db().delete(cronRuns).where(eq(cronRuns.name, "monitor:slow"));

const alertState = async (name: string) =>
  (
    await db()
      .select()
      .from(monitorAlerts)
      .where(eq(monitorAlerts.name, name as never))
  )[0];

beforeEach(async () => {
  await db().delete(monitorAlerts);
  await db().delete(monitorCounts);
  await db().delete(aiUsage);
  await db().delete(emailLog);
  await resetSlowChecks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("GET /api/health", () => {
  it("reports the database, storage and cron, and nothing else", async () => {
    await db().delete(cronRuns).where(eq(cronRuns.name, "cron"));
    const res = await call("/api/health");
    expect(res.status).toBe(200);
    const body = healthResponseSchema.parse(await res.json());
    expect(body).toEqual({
      ok: true,
      database: "ok",
      storage: "ok",
      cron: "unknown",
      lastCronAt: null,
    });
  });

  it("is ok while the cron runs on time", async () => {
    const at = Date.now() - 4 * 60_000;
    await db()
      .insert(cronRuns)
      .values({ name: "cron", lastRunAt: at })
      .onConflictDoUpdate({ target: cronRuns.name, set: { lastRunAt: at } });
    const body = healthResponseSchema.parse(await (await call("/api/health")).json());
    expect(body).toMatchObject({ ok: true, cron: "ok", lastCronAt: at });
  });

  it("answers 503 when the cron hasn't run for 15 minutes", async () => {
    const at = Date.now() - 16 * 60_000;
    await db()
      .insert(cronRuns)
      .values({ name: "cron", lastRunAt: at })
      .onConflictDoUpdate({ target: cronRuns.name, set: { lastRunAt: at } });
    const res = await call("/api/health");
    expect(res.status).toBe(503);
    expect(healthResponseSchema.parse(await res.json())).toMatchObject({ ok: false, cron: "late" });
    await db().delete(cronRuns).where(eq(cronRuns.name, "cron"));
  });

  it("says paused, not late, while the app is read-only", async () => {
    const at = Date.now() - 60 * 60_000;
    await db()
      .insert(cronRuns)
      .values({ name: "cron", lastRunAt: at })
      .onConflictDoUpdate({ target: cronRuns.name, set: { lastRunAt: at } });
    const res = await app.fetch(
      new Request("https://tishu.test/api/health", { headers: { "cf-connecting-ip": randomIp() } }),
      { ...env, READ_ONLY: "1" },
      { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext,
    );
    expect(res.status).toBe(200);
    expect(healthResponseSchema.parse(await res.json())).toMatchObject({
      ok: true,
      cron: "paused",
    });
    await db().delete(cronRuns).where(eq(cronRuns.name, "cron"));
  });

  it("answers 503 when file storage or the database is down", async () => {
    const ctx = {
      waitUntil: () => {},
      passThroughOnException: () => {},
    } as unknown as ExecutionContext;
    const brokenFiles = {
      ...env.FILES,
      head: () => Promise.reject(new Error("R2 down")),
    } as unknown as R2Bucket;
    const storage = await app.fetch(
      new Request("https://tishu.test/api/health", { headers: { "cf-connecting-ip": randomIp() } }),
      { ...env, FILES: brokenFiles },
      ctx,
    );
    expect(storage.status).toBe(503);
    expect(healthResponseSchema.parse(await storage.json())).toMatchObject({
      ok: false,
      database: "ok",
      storage: "down",
    });

    const brokenDb = {
      prepare: () => {
        throw new Error("D1 down");
      },
      batch: () => Promise.reject(new Error("D1 down")),
    } as unknown as D1Database;
    const database = await app.fetch(
      new Request("https://tishu.test/api/health", { headers: { "cf-connecting-ip": randomIp() } }),
      { ...env, DB: brokenDb },
      ctx,
    );
    expect(database.status).toBe(503);
    expect(healthResponseSchema.parse(await database.json())).toMatchObject({
      ok: false,
      database: "down",
    });
  });
});

describe("server errors", () => {
  it("are counted in five-minute buckets", async () => {
    const at = Math.floor(NOW / BUCKET_MS) * BUCKET_MS + 1000;
    await recordServerError(db(), at);
    await recordServerError(db(), at + 1000);
    await recordServerError(db(), at - BUCKET_MS);
    expect(await serverErrorsSince(db(), at)).toBe(2);
    expect(await serverErrorsSince(db(), at - BUCKET_MS)).toBe(3);
  });

  it("are counted when a request fails", async () => {
    // A database that fails only for the waitlist's insert: the route throws, the app answers 500, and the count is
    // written through the same database, which still works for it.
    const failing = new Proxy(env.DB, {
      get(target, prop) {
        if (prop === "prepare") {
          return (query: string) => {
            if (/insert into "waitlist"/i.test(query)) throw new Error("Boom");
            return target.prepare(query);
          };
        }
        const value = Reflect.get(target, prop) as unknown;
        return typeof value === "function"
          ? (value as (...a: unknown[]) => unknown).bind(target)
          : value;
      },
    });
    const pending: Promise<unknown>[] = [];
    const ctx = {
      waitUntil: (work: Promise<unknown>) => pending.push(work),
      passThroughOnException: () => {},
    } as unknown as ExecutionContext;
    const before = await serverErrorsSince(db(), Date.now() - BUCKET_MS);
    const res = await app.fetch(
      new Request("https://tishu.test/api/waitlist", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://tishu.test",
          "cf-connecting-ip": randomIp(),
        },
        body: JSON.stringify({
          email: `x-${ulid().toLowerCase()}@example.com`,
          teamSize: "1",
          note: "",
        }),
      }),
      { ...env, DB: failing },
      ctx,
    );
    expect(res.status).toBe(500);
    await Promise.all(pending);
    expect(await serverErrorsSince(db(), Date.now() - BUCKET_MS)).toBe(before + 1);
  });

  it("aren't counted for the health check's own 503", async () => {
    const at = Date.now() - 20 * 60_000;
    await db()
      .insert(cronRuns)
      .values({ name: "cron", lastRunAt: at })
      .onConflictDoUpdate({ target: cronRuns.name, set: { lastRunAt: at } });
    const before = await serverErrorsSince(db(), Date.now() - BUCKET_MS);
    expect((await call("/api/health")).status).toBe(503);
    expect(await serverErrorsSince(db(), Date.now() - BUCKET_MS)).toBe(before);
    await db().delete(cronRuns).where(eq(cronRuns.name, "cron"));
  });
});

describe("alerts", () => {
  it("errors: starts, repeats after 12 hours, and stops", async () => {
    for (let i = 0; i < 25; i++) await recordServerError(db(), NOW);
    const first = fakeFetch();
    const started = await run(NOW, { fetchFn: first.fetchFn });
    expect(started.sent).toContainEqual({ name: "errors", event: "started" });
    expect(first.alerts()[0]).toContain("[TishU local] Server errors are high");
    expect(first.alerts()[0]).toContain("25 server errors in the last 15 minutes");
    expect(first.alerts()[0]).toContain("docs/runbook.md#alert-server-errors");
    expect((await alertState("errors"))?.firing).toBe(true);

    // Still firing five minutes later: nothing new is sent.
    for (let i = 0; i < 25; i++) await recordServerError(db(), NOW + 5 * 60_000);
    const quiet = await run(NOW + 5 * 60_000);
    expect(quiet.sent.filter((s) => s.name === "errors")).toEqual([]);

    // Still firing 12 hours later: sent again.
    const later = NOW + 12 * HOUR_MS;
    for (let i = 0; i < 25; i++) await recordServerError(db(), later);
    const still = fakeFetch();
    const again = await run(later, { fetchFn: still.fetchFn });
    expect(again.sent).toContainEqual({ name: "errors", event: "still" });
    expect(still.alerts()[0]).toContain("Still happening: Server errors are high");

    // Quiet for 15 minutes: closed once.
    const done = fakeFetch();
    const stopped = await run(later + 20 * 60_000, { fetchFn: done.fetchFn });
    expect(stopped.sent).toContainEqual({ name: "errors", event: "stopped" });
    expect(done.alerts()[0]).toContain("Resolved: Server errors are high");
    expect((await alertState("errors"))?.firing).toBe(false);
  });

  it("errors: the threshold can be changed", async () => {
    for (let i = 0; i < 3; i++) await recordServerError(db(), NOW);
    const result = await run(NOW, { env: monitorEnv({ ALERT_ERRORS_15M: "3" }) });
    expect(result.sent).toContainEqual({ name: "errors", event: "started" });
  });

  it("cron_stopped: fires when the previous run was more than 15 minutes ago, and closes on the next run", async () => {
    expect(checkCronGap(null, NOW)).toBeNull();
    const late = fakeFetch();
    const result = await run(NOW, { previousRun: NOW - 40 * 60_000, fetchFn: late.fetchFn });
    expect(result.sent).toContainEqual({ name: "cron_stopped", event: "started" });
    expect(late.alerts()[0]).toContain("didn't run for 40 minutes");
    const next = await run(NOW + 5 * 60_000, { previousRun: NOW });
    expect(next.sent).toContainEqual({ name: "cron_stopped", event: "stopped" });
  });

  it("usage: requests, database reads and writes, and file storage from Cloudflare's analytics", async () => {
    const limits = PLAN_LIMITS.free;
    const high = fakeFetch({
      requests: limits.requestsPerDay * 0.7,
      rowsRead: limits.d1RowsReadPerDay * 0.75,
      rowsWritten: limits.d1RowsWrittenPerDay * 0.9,
      r2: limits.r2Bytes * 0.8,
    });
    const withAnalytics = monitorEnv({
      ANALYTICS_ACCOUNT_ID: "account-1",
      ANALYTICS_API_TOKEN: "token-1",
    });
    const result = await run(NOW, { env: withAnalytics, fetchFn: high.fetchFn });
    for (const name of ["requests", "d1_reads", "d1_writes", "r2_storage"] as const) {
      expect(result.sent).toContainEqual({ name, event: "started" });
    }
    const query = high.posted.find((p) => p.url === "https://api.cloudflare.com/client/v4/graphql");
    expect(query?.headers.get("authorization")).toBe("Bearer token-1");
    expect(JSON.parse(query?.body ?? "{}")).toEqual({
      query: USAGE_QUERY,
      variables: usageVariables("account-1", NOW),
    });
    expect(high.alerts().join("\n")).toContain("70,000 requests today (UTC), 70% of 100,000");

    // Below 70% the next hour: each closes.
    await resetSlowChecks();
    const low = fakeFetch({ requests: 10, rowsRead: 10, rowsWritten: 10, r2: 10 });
    const after = await run(NOW + HOUR_MS, { env: withAnalytics, fetchFn: low.fetchFn });
    for (const name of ["requests", "d1_reads", "d1_writes", "r2_storage"] as const) {
      expect(after.sent).toContainEqual({ name, event: "stopped" });
    }
  });

  it("usage: an analytics answer that fails leaves the alerts as they were", async () => {
    await db()
      .insert(monitorAlerts)
      .values({ name: "requests", firing: true, since: NOW - HOUR_MS, lastSentAt: NOW - HOUR_MS });
    const failing = fakeFetch(null);
    const result = await run(NOW, {
      env: monitorEnv({ ANALYTICS_ACCOUNT_ID: "a", ANALYTICS_API_TOKEN: "t" }),
      fetchFn: failing.fetchFn,
    });
    expect(result.checked).not.toContain("requests");
    expect((await alertState("requests"))?.firing).toBe(true);
  });

  it("usage: paid plan limits are used when CLOUDFLARE_PLAN is paid", async () => {
    const usage = fakeFetch({
      requests: PLAN_LIMITS.free.requestsPerDay,
      rowsRead: 0,
      rowsWritten: 0,
      r2: 0,
    });
    const result = await run(NOW, {
      env: monitorEnv({
        ANALYTICS_ACCOUNT_ID: "a",
        ANALYTICS_API_TOKEN: "t",
        CLOUDFLARE_PLAN: "paid",
      }),
      fetchFn: usage.fetchFn,
    });
    expect(result.checked).toContain("requests");
    expect(result.sent.map((s) => s.name)).not.toContain("requests");
  });

  it("readUsage takes the newest reading of each bucket and refuses an error answer", () => {
    expect(readUsage(graphqlAnswer({ requests: 5, rowsRead: 6, rowsWritten: 7, r2: 8 }))).toEqual({
      requests: 5,
      d1RowsRead: 6,
      d1RowsWritten: 7,
      r2Bytes: 8,
    });
    expect(readUsage({ data: null, errors: [{ message: "no" }] })).toBeNull();
    expect(readUsage("nonsense")).toBeNull();
  });

  it("file storage: counts attachments when the analytics aren't set up", async () => {
    const team = await makeTeam("Storage");
    const taskId = ulid();
    await db()
      .insert(tasks)
      .values({
        id: taskId,
        teamId: team.teamId,
        projectId: team.projectA,
        title: "Big file",
        createdBy: team.adminId,
        createdAt: NOW,
        updatedAt: NOW,
      } as typeof tasks.$inferInsert);
    await db()
      .insert(attachments)
      .values({
        id: ulid(),
        teamId: team.teamId,
        taskId,
        r2Key: `team/${team.teamId}/big`,
        filename: "big.bin",
        size: Math.round(PLAN_LIMITS.free.r2Bytes * 0.71),
        type: "application/octet-stream",
        uploadedBy: team.adminId,
        createdAt: NOW,
      });
    const watch = fakeFetch();
    const result = await run(NOW, { fetchFn: watch.fetchFn });
    expect(result.sent).toContainEqual({ name: "r2_storage", event: "started" });
    expect(watch.alerts().join("\n")).toContain("attachments only");
    await db().delete(attachments).where(eq(attachments.taskId, taskId));
  });

  it("database size: read from D1 and compared with the plan", async () => {
    const bytes = await databaseBytes(env.DB);
    expect(bytes === null || bytes > 0).toBe(true);
    const limit = PLAN_LIMITS.free.d1DatabaseBytes;
    expect(checkDatabaseSize(limit * 0.7, PLAN_LIMITS.free)?.firing).toBe(true);
    expect(checkDatabaseSize(limit * 0.5, PLAN_LIMITS.free)?.firing).toBe(false);
    expect(checkDatabaseSize(null, PLAN_LIMITS.free)).toBeNull();
  });

  it("backups: fires when the newest backup is over 26 hours old, or there is none", async () => {
    const bucket = (ages: number[]) =>
      ({
        list: async () => ({
          objects: ages.map((age, i) => ({
            key: `local/backup-${i}.sql`,
            uploaded: new Date(NOW - age * HOUR_MS),
          })),
          truncated: false,
        }),
      }) as unknown as R2Bucket;

    const old = await run(NOW, { env: monitorEnv({ BACKUPS: bucket([30, 54]) }) });
    expect(old.sent).toContainEqual({ name: "backups", event: "started" });
    expect((await alertState("backups"))?.detail).toBe("The newest backup is 30 hours old.");

    await resetSlowChecks();
    const fresh = await run(NOW, { env: monitorEnv({ BACKUPS: bucket([3, 27]) }) });
    expect(fresh.sent).toContainEqual({ name: "backups", event: "stopped" });

    await resetSlowChecks();
    const none = await run(NOW, { env: monitorEnv({ BACKUPS: bucket([]) }) });
    expect(none.sent).toContainEqual({ name: "backups", event: "started" });

    // No bucket bound (local, staging): not checked.
    await resetSlowChecks();
    expect((await run(NOW)).checked).not.toContain("backups");
  });

  it("ai_spend: fires at 80% of the global monthly budget", async () => {
    const team = await makeTeam("AI");
    const spend = (micros: number, at: number) =>
      db().insert(aiUsage).values({
        id: ulid(),
        teamId: team.teamId,
        memberId: team.adminId,
        feature: "task_draft",
        model: "claude-test",
        estimatedCost: micros,
        outcome: "ok",
        at,
      });
    // Last month's spend doesn't count.
    await spend(90_000_000, Date.UTC(2026, 10, 30));
    await spend(7_000_000, NOW - HOUR_MS);
    const budget = monitorEnv({ AI_GLOBAL_MONTHLY_BUDGET_USD: "10" });
    expect((await run(NOW, { env: budget })).sent.map((s) => s.name)).not.toContain("ai_spend");
    await spend(1_000_000, NOW - 1000);
    await resetSlowChecks();
    const watch = fakeFetch();
    const result = await run(NOW, { env: budget, fetchFn: watch.fetchFn });
    expect(result.sent).toContainEqual({ name: "ai_spend", event: "started" });
    expect(watch.alerts().join("\n")).toContain("$8.00, 80% of $10.00");

    // No budget set: not checked.
    await resetSlowChecks();
    expect((await run(NOW)).checked).not.toContain("ai_spend");
  });

  it("email_bounces: fires when at least 5 and 5% of the day's emails bounced or were marked as spam", async () => {
    const mail = async (
      status: "sent" | "bounced" | "complained",
      n: number,
      at = NOW - HOUR_MS,
    ) => {
      // D1 takes 100 values a query, so ten rows at a time.
      for (let done = 0; done < n; done += 10) {
        await db()
          .insert(emailLog)
          .values(
            Array.from({ length: Math.min(10, n - done) }, () => ({
              id: ulid(),
              teamId: null,
              memberId: null,
              toHash: "x",
              kind: "invite" as const,
              status,
              createdAt: at,
            })),
          );
      }
    };
    await mail("sent", 40);
    await mail("bounced", 4);
    expect((await run(NOW)).sent.map((s) => s.name)).not.toContain("email_bounces");
    await mail("complained", 1);
    // Older than a day: doesn't count.
    await mail("bounced", 20, NOW - 2 * 24 * HOUR_MS);
    await resetSlowChecks();
    const result = await run(NOW);
    expect(result.sent).toContainEqual({ name: "email_bounces", event: "started" });
    expect((await alertState("email_bounces"))?.detail).toBe(
      "5 of 45 emails in the last day bounced or were marked as spam.",
    );
  });

  it("runs the slower checks once an hour", async () => {
    const first = await run(NOW);
    expect(first.checked).toContain("email_bounces");
    const soon = await run(NOW + 10 * 60_000);
    expect(soon.checked).not.toContain("email_bounces");
    expect(soon.checked).toContain("errors");
    const later = await run(NOW + HOUR_MS);
    expect(later.checked).toContain("email_bounces");
  });

  it("emails ALERT_EMAIL where email is set up", async () => {
    for (let i = 0; i < 25; i++) await recordServerError(db(), NOW);
    const sent: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.startsWith("https://resend.test")) throw new Error(`Unexpected fetch to ${url}`);
      sent.push(String(init?.body ?? ""));
      return Response.json({ id: `email-${sent.length}` });
    });
    await runMonitor(
      {
        db: db(),
        env: { ...env, ALERT_EMAIL: "ops@tishu.test, second@tishu.test" },
        mailer: mailerFor(env),
        previousRun: NOW - 5 * 60_000,
      },
      NOW,
    );
    expect(sent).toHaveLength(2);
    expect(sent[0]).toContain("ops@tishu.test");
    expect(sent[0]).toContain("Server errors are high");
    const rows = await db().select().from(emailLog).where(eq(emailLog.kind, "alert"));
    expect(rows.map((row) => row.status)).toEqual(["sent", "sent"]);
  });

  it("with no channel set up, the alert is still recorded and logged", async () => {
    for (let i = 0; i < 25; i++) await recordServerError(db(), NOW);
    const spy = vi.spyOn(console, "error");
    const result = await run(NOW, { env: { ...env } });
    expect(result.sent).toContainEqual({ name: "errors", event: "started" });
    expect(spy.mock.calls.flat().join(" ")).toContain('"alert":"errors"');
    expect((await alertState("errors"))?.firing).toBe(true);
  });

  it("refuses a webhook that isn't https", async () => {
    for (let i = 0; i < 25; i++) await recordServerError(db(), NOW);
    const watch = fakeFetch();
    await run(NOW, {
      env: monitorEnv({ ALERT_WEBHOOK_URL: "http://hooks.tishu.test/x" }),
      fetchFn: watch.fetchFn,
    });
    expect(watch.posted).toEqual([]);
  });

  it("every alert names its runbook section", () => {
    for (const name of ALERT_NAMES) {
      const { subject, lines } = alertText("production", "started", {
        name,
        firing: true,
        detail: "1",
      });
      expect(subject.startsWith("[TishU production] ")).toBe(true);
      expect(lines[1]).toBe(`What to do: docs/runbook.md#${RUNBOOK_ANCHORS[name]}`);
    }
  });
});

describe("the scheduled run", () => {
  it("runs the monitor after the jobs, with the gap since the run before", async () => {
    const before = NOW - 30 * 60_000;
    await db()
      .insert(cronRuns)
      .values({ name: "cron", lastRunAt: before })
      .onConflictDoUpdate({ target: cronRuns.name, set: { lastRunAt: before } });
    const pending: Promise<unknown>[] = [];
    const watch = fakeFetch();
    await runScheduled(
      { db: db(), keys: {}, waitUntil: (work) => pending.push(work) },
      monitorEnv(),
      NOW,
      watch.fetchFn,
    );
    await Promise.allSettled(pending);
    expect(await lastCronRun(db())).toBe(NOW);
    expect(watch.alerts().join("\n")).toContain("The scheduled jobs stopped for a while");
    await db().delete(cronRuns).where(like(cronRuns.name, "%"));
  });

  it("counts a failed run as a server error, still runs the monitor, and fails", async () => {
    // The jobs read the teams; that one query fails. The monitor's own queries still work.
    const real = db();
    const broken = new Proxy(real, {
      get(target, prop) {
        if (prop !== "select") return Reflect.get(target, prop) as unknown;
        return (...args: Parameters<typeof real.select>) => {
          const query = target.select(...args);
          return new Proxy(query, {
            get(q, key) {
              if (key !== "from") return Reflect.get(q, key) as unknown;
              return (table: unknown) => {
                if (table === teams) throw new Error("Jobs failed");
                return q.from(table as never);
              };
            },
          });
        };
      },
    });
    const before = await serverErrorsSince(db(), NOW);
    await expect(
      runScheduled(
        { db: broken, keys: {}, waitUntil: () => {} },
        monitorEnv(),
        NOW,
        fakeFetch().fetchFn,
      ),
    ).rejects.toThrow("Jobs failed");
    expect(await serverErrorsSince(db(), NOW)).toBe(before + 1);
  });
});

describe("the status note", () => {
  const SAME_ORIGIN = { origin: "https://tishu.test" };

  async function operatorCookie() {
    const result = await googleSignIn("operator@tishu.test", {
      forOperator: true,
      sub: `sub-${crypto.randomUUID()}`,
    });
    if (!result.operator) throw new Error("no operator session");
    return result.operator;
  }
  const op = (cookie: string, path: string, body: unknown) =>
    call(`/api/operator${path}`, {
      body,
      headers: { cookie: `tishu_operator=${cookie}`, ...SAME_ORIGIN },
    });

  it("is set and cleared by an operator, and anyone can read it", async () => {
    await db().delete(statusNote);
    expect(statusResponseSchema.parse(await (await call("/api/status")).json())).toEqual({
      note: null,
    });
    const cookie = await operatorCookie();
    const set = await op(cookie, "/status", {
      message: "  Email is slow today. <b>We're on it.</b>  ",
      level: "warning",
    });
    expect(set.status).toBe(200);
    const note = statusResponseSchema.parse(await (await call("/api/status")).json()).note;
    // Kept exactly as plain text, trimmed: the app shows it as text, never as markup.
    expect(note).toMatchObject({
      message: "Email is slow today. <b>We're on it.</b>",
      level: "warning",
    });

    expect((await op(cookie, "/status/clear", {})).status).toBe(200);
    expect(statusResponseSchema.parse(await (await call("/api/status")).json()).note).toBeNull();
    const again = await op(cookie, "/status/clear", {});
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual(errorBody("operator_no_status_note"));
  });

  it("refuses an empty or long note", async () => {
    const cookie = await operatorCookie();
    for (const message of ["   ", "x".repeat(STATUS_NOTE_MAX + 1)]) {
      expect((await op(cookie, "/status", { message, level: "info" })).status).toBe(400);
    }
    expect((await op(cookie, "/status", { message: "Hi", level: "loud" })).status).toBe(400);
  });

  it("can't be set without an operator session", async () => {
    const res = await call("/api/operator/status", {
      body: { message: "Hi", level: "info" },
      headers: SAME_ORIGIN,
    });
    expect(res.status).toBe(404);
  });
});
