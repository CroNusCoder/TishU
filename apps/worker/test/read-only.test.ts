import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import app from "../src/index";
import { scheduled } from "../src/cron";
import { makeTeam, signIn } from "./helpers";

// Step 2.14: the READ_ONLY switch in docs/runbook.md.

const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined };

async function call(
  readOnly: boolean,
  token: string,
  method: string,
  path: string,
  body?: unknown,
) {
  const res = await app.fetch(
    new Request(`https://tishu.test${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    (readOnly ? { ...env, READ_ONLY: "1" } : env) as typeof env,
    ctx as unknown as ExecutionContext,
  );
  return res;
}

describe("read-only", () => {
  it("refuses every change in plain words, and still shows everything", async () => {
    const team = await makeTeam();
    const { token } = await signIn(team.adminId);
    const task = { projectId: team.projectA, title: "Write the brief" };

    const refused = await call(true, token, "POST", "/api/tasks", task);
    expect(refused.status).toBe(503);
    expect(refused.headers.get("retry-after")).toBe("600");
    const body = (await refused.json()) as { error: string; message: string; requestId: string };
    expect(body.error).toBe("read_only");
    expect(body.message).toContain("read-only");
    expect(body.requestId).toMatch(/^[0-9a-z]{8}$/);

    expect((await call(true, token, "GET", "/api/home")).status).toBe(200);
    expect((await call(true, token, "GET", "/api/tasks?scope=everyone")).status).toBe(200);

    // Turned off, the same request goes through.
    expect((await call(false, token, "POST", "/api/tasks", task)).status).toBe(201);
  });

  it("still lets people sign out, here or everywhere", async () => {
    const team = await makeTeam();
    for (const path of ["/api/auth/signout", "/api/logout/all"]) {
      const { token } = await signIn(team.memberId);
      const res = await call(true, token, "POST", path, {});
      expect(res.status, path).toBeLessThan(400);
    }
  });

  it("only the value 1 turns it on", async () => {
    const team = await makeTeam();
    const { token } = await signIn(team.adminId);
    const res = await app.fetch(
      new Request("https://tishu.test/api/tasks", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ projectId: team.projectA, title: "Another" }),
      }),
      { ...env, READ_ONLY: "0" } as typeof env,
      ctx as unknown as ExecutionContext,
    );
    expect(res.status).toBe(201);
  });

  it("the cron does nothing while it's on", async () => {
    let started = 0;
    const counting = { waitUntil: () => (started += 1), passThroughOnException: () => undefined };
    const controller = {
      scheduledTime: Date.now(),
      cron: "*/15 * * * *",
      noRetry: () => undefined,
    };
    scheduled(
      controller as unknown as ScheduledController,
      { ...env, READ_ONLY: "1" } as typeof env,
      counting as unknown as ExecutionContext,
    );
    expect(started).toBe(0);
  });
});
