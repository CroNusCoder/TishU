// `pnpm load-test --url http://localhost:8787 [--minutes 10] [--members 15]`. Step 25's load test.
//
// Signs in with the local-only dev sign-in (step 1.05), so for now it runs against the local Worker only: staging has
// Google sign-in, which a script can't use. It signs in as the seeded owner, or LOAD_ADMIN_EMAIL, adds test members and
// a project, runs them for the time given, then revokes them and archives the project.
import { parseArgs } from "node:util";
import {
  changesResponseSchema,
  idResponseSchema,
  memberResponseSchema,
  projectResponseSchema,
  taskDetailSchema,
} from "@tishu/shared";
import type { z } from "zod";
import { SEED_OWNER_EMAIL } from "../src/db/seed";
import { isAllowedTarget, REQUEST_CAP, type Sample, summarise } from "./lib/load";

const { values } = parseArgs({
  options: {
    url: { type: "string" },
    minutes: { type: "string", default: "10" },
    members: { type: "string", default: "15" },
  },
});
const base = values.url?.replace(/\/$/, "");
if (!base || !isAllowedTarget(base)) throw new Error("Use --url with staging or localhost.");

if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(base)) {
  throw new Error(
    "Until Google sign-in has a test path, the load test runs against the local Worker only.",
  );
}
const adminEmail = process.env.LOAD_ADMIN_EMAIL ?? SEED_OWNER_EMAIL;

const POLL_MS = 30_000;
const ADMIN_TASK_MS = 120_000;
const DAY_MS = 24 * 60 * 60 * 1000;
// Leaves room to clean up without going over the cap.
const RUN_CAP = REQUEST_CAP - 100;

const samples: Sample[] = [];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const pick = <T>(list: T[]) => list[Math.floor(Math.random() * list.length)];

type Method = "GET" | "POST" | "PATCH";

/** Everything goes through here, so every request is counted and timed. Never logs a token or a code. */
async function send(
  token: string | null,
  label: string,
  method: Method,
  path: string,
  body?: unknown,
) {
  const started = performance.now();
  try {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        // Every write must say it's JSON, even one with no body.
        ...(method === "GET" ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    samples.push({ label, status: res.status, ms: performance.now() - started });
    return { res, text };
  } catch {
    samples.push({ label, status: 0, ms: performance.now() - started });
    return null;
  }
}

async function json<T extends z.ZodType>(
  schema: T,
  ...args: Parameters<typeof send>
): Promise<z.infer<T>> {
  const reply = await send(...args);
  if (!reply?.res.ok) throw new Error(`${args[1]} failed: ${reply?.res.status ?? "no response"}`);
  return schema.parse(JSON.parse(reply.text));
}

async function signIn(email: string) {
  const reply = await send(null, "POST /api/auth/dev", "POST", "/api/auth/dev", { email });
  if (!reply?.res.ok) throw new Error(`Sign-in failed: ${reply?.res.status ?? "no response"}`);
  const token = /tishu_session=([^;]+)/.exec(reply.res.headers.get("set-cookie") ?? "")?.[1];
  if (!token) throw new Error("Sign-in gave no session.");
  return token;
}

type Person = {
  id: string;
  name: string;
  token: string;
  tasks: { id: string; itemIds: string[] }[];
  checkedIn: boolean;
};

const openHome = async ({ token }: Person) => {
  await send(token, "GET /api/home", "GET", "/api/home");
  await send(token, "GET /api/notifications/unread", "GET", "/api/notifications/unread");
};

// What someone does between polls, each roughly as likely as the others.
const ACTIONS: ((person: Person, people: Person[], projectId: string) => Promise<unknown>)[] = [
  async ({ token, tasks }) => {
    await send(token, "GET /api/tasks", "GET", "/api/tasks?scope=mine");
    await send(token, "GET /api/tasks/:id", "GET", `/api/tasks/${pick(tasks)?.id}`);
  },
  async ({ token, tasks }) => {
    const task = pick(tasks);
    await send(
      token,
      "PATCH /api/tasks/:id/checklist/:item",
      "PATCH",
      `/api/tasks/${task?.id}/checklist/${task && pick(task.itemIds)}`,
      { done: Math.random() < 0.5 },
    );
  },
  ({ token, tasks }, people) =>
    send(token, "POST /api/tasks/:id/comments", "POST", `/api/tasks/${pick(tasks)?.id}/comments`, {
      body: `@${pick(people)?.name} a note from the load test`,
    }),
  ({ token, tasks }) =>
    send(token, "PATCH /api/tasks/:id", "PATCH", `/api/tasks/${pick(tasks)?.id}`, {
      status: pick(["todo", "doing", "submitted", "changes_requested", "done"]),
    }),
  ({ token }) => send(token, "GET /api/search", "GET", "/api/search?q=load"),
  ({ token }) => send(token, "GET /api/prompts", "GET", "/api/prompts"),
  async ({ token }) => {
    await send(token, "GET /api/projects/tree", "GET", "/api/projects/tree");
    await send(token, "GET /api/tasks", "GET", "/api/tasks?scope=everyone");
  },
  ({ token }) => send(token, "GET /api/team", "GET", "/api/team"),
  async ({ token }) => {
    await send(token, "GET /api/notifications", "GET", "/api/notifications");
    await send(token, "POST /api/notifications/read-all", "POST", "/api/notifications/read-all");
  },
  async (person, _people, projectId) => {
    if (person.checkedIn) return;
    person.checkedIn = true;
    await send(person.token, "POST /api/checkins", "POST", "/api/checkins", {
      projectId,
      done: "Load test",
    });
    await send(person.token, "GET /api/checkins/today", "GET", "/api/checkins/today");
  },
];

let stopping = false;
process.on("SIGINT", () => {
  stopping = true;
});
const over = (end: number) => stopping || Date.now() >= end || samples.length >= RUN_CAP;

async function behave(person: Person, people: Person[], projectId: string, end: number) {
  await sleep(Math.random() * POLL_MS);
  await send(person.token, "GET /api/me", "GET", "/api/me");
  await openHome(person);
  await send(person.token, "GET /api/checkins/today", "GET", "/api/checkins/today");

  let since = Date.now();
  while (!over(end)) {
    await sleep(POLL_MS);
    const poll = await send(person.token, "GET /api/changes", "GET", `/api/changes?since=${since}`);
    if (poll?.res.ok) {
      const { changed, now } = changesResponseSchema.parse(JSON.parse(poll.text));
      since = now;
      if (changed) await openHome(person);
    }
    if (Math.random() < 0.5) await pick(ACTIONS)?.(person, people, projectId);
  }
}

async function adminWork(token: string, projectId: string, people: Person[], end: number) {
  while (!over(end)) {
    await sleep(ADMIN_TASK_MS);
    if (over(end)) return;
    await send(token, "POST /api/tasks", "POST", "/api/tasks", {
      projectId,
      title: "Load test extra task",
      assigneeId: pick(people)?.id,
      dueAt: Date.now() + 3 * DAY_MS,
      remindBefore: false,
      remindAtDeadline: false,
    });
  }
}

const adminToken = await signIn(adminEmail);
const stamp = new Date().toISOString().slice(0, 16);
const { id: projectId } = await json(
  projectResponseSchema,
  adminToken,
  "POST /api/projects",
  "POST",
  "/api/projects",
  { name: `Load test ${stamp}` },
);

const people: Person[] = [];
const started = Date.now();
try {
  for (let i = 0; i < Number(values.members); i += 1) {
    const added = await json(
      memberResponseSchema,
      adminToken,
      "POST /api/members",
      "POST",
      "/api/members",
      {
        name: `Load ${i + 1}`,
        email: `load-${i + 1}-${Date.now()}@example.com`,
        role: "member",
        projectIds: [projectId],
        endsOn: new Date(Date.now() + 2 * DAY_MS).toISOString().slice(0, 10),
      },
    );
    const person: Person = {
      id: added.member.id,
      name: added.member.name,
      token: await signIn(added.member.email ?? ""),
      tasks: [],
      checkedIn: false,
    };
    people.push(person);
    for (let t = 0; t < 3; t += 1) {
      const { id } = await json(
        idResponseSchema,
        adminToken,
        "POST /api/tasks",
        "POST",
        "/api/tasks",
        {
          projectId,
          title: `Load test task ${t + 1} for ${person.name}`,
          details: "Made by the load test.",
          assigneeId: person.id,
          dueAt: Date.now() + 3 * DAY_MS,
          remindBefore: false,
          remindAtDeadline: false,
          checklist: ["First", "Second", "Third"],
        },
      );
      const detail = await json(
        taskDetailSchema,
        person.token,
        "GET /api/tasks/:id",
        "GET",
        `/api/tasks/${id}`,
      );
      person.tasks.push({ id, itemIds: detail.checklist.map((item) => item.id) });
    }
  }

  const end = Date.now() + Number(values.minutes) * 60_000;
  await Promise.all([
    ...people.map((person) => behave(person, people, projectId, end)),
    adminWork(adminToken, projectId, people, end),
  ]);
} finally {
  const notCleaned: string[] = [];
  for (const person of people) {
    const revoked = await send(
      adminToken,
      "POST /api/members/:id/revoke",
      "POST",
      `/api/members/${person.id}/revoke`,
    );
    if (!revoked?.res.ok) notCleaned.push(person.name);
  }
  const archived = await send(
    adminToken,
    "POST /api/projects/:id/archive",
    "POST",
    `/api/projects/${projectId}/archive`,
  );
  if (!archived?.res.ok) notCleaned.push(`the project "Load test ${stamp}"`);
  if (notCleaned.length > 0) {
    console.error(`NOT CLEANED UP, remove by hand: ${notCleaned.join(", ")}`);
    process.exitCode = 1;
  }

  const seconds = (Date.now() - started) / 1000;
  const failed = samples.filter((sample) => sample.status < 200 || sample.status >= 400);
  console.log(`${samples.length} requests in ${Math.round(seconds)} s, ${failed.length} failed.`);
  console.log(
    `Statuses of the failures: ${[...new Set(failed.map((sample) => sample.status))].join(", ") || "none"}`,
  );
  console.table(summarise(samples));
}
