import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { ulid } from "ulid";
import { describe, expect, it } from "vitest";
import { newSession } from "../src/auth/sessions";
import {
  checklistItems,
  members,
  projectAccess,
  projects,
  sessions,
  tasks,
} from "../src/db/schema";
import app from "../src/index";
import { as, db, makeTeam } from "./helpers";

// Runs the real handlers against a D1 binding that adds up `meta.rows_read`, the number the free plan's limit counts.

type Stmt = D1PreparedStatement;

function meter(real: D1Database) {
  const totals = { rows: 0, statements: 0 };
  const breakdown: number[] = [];
  const originals = new WeakMap<object, Stmt>();
  const add = (meta: D1Meta | undefined) => {
    totals.rows += meta?.rows_read ?? 0;
    totals.statements += 1;
    breakdown.push(meta?.rows_read ?? 0);
  };

  const wrap = (statement: Stmt): Stmt => {
    const proxy = new Proxy(statement, {
      get(target, prop) {
        if (prop === "bind") {
          return (...args: unknown[]) => wrap(target.bind(...args));
        }
        if (prop === "all" || prop === "run") {
          return async () => {
            const result = await target.all();
            add(result.meta);
            return result;
          };
        }
        if (prop === "raw") {
          // raw() returns no meta, so run it once more just to read the count.
          return async (options: { columnNames?: boolean }) => {
            add((await target.all()).meta);
            return options?.columnNames ? target.raw({ columnNames: true }) : target.raw();
          };
        }
        const value: unknown = Reflect.get(target, prop);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    originals.set(proxy, statement);
    return proxy;
  };

  const database = new Proxy(real, {
    get(target, prop) {
      if (prop === "prepare") return (query: string) => wrap(target.prepare(query));
      if (prop === "batch") {
        return async (statements: Stmt[]) => {
          const results = await target.batch(statements.map((s) => originals.get(s) ?? s));
          for (const result of results) add(result.meta);
          return results;
        };
      }
      const value: unknown = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { database, totals: Object.assign(totals, { breakdown }) };
}

/** A team the size the plan expects: 15 people, the real project tree, and a busy task list. */
async function busyTeam() {
  const team = await makeTeam("Busy");
  const now = Date.now();
  // A separate branch from project A, so an intern on one lab sees only that lab (and project A, from makeTeam).
  const parent = await team.addProject("Labs");
  const leaves: string[] = [];
  for (const name of [
    "Coding",
    "Electronics",
    "Language",
    "AI",
    "Commerce",
    "Contest",
    "Website",
  ]) {
    leaves.push(await team.addProject(name, parent));
  }
  const people = [team.internId];
  for (let i = 0; i < 12; i += 1) people.push(await team.addMember(`Intern ${i}`, "member"));
  for (const person of people) {
    await db()
      .insert(projectAccess)
      .values({
        teamId: team.teamId,
        memberId: person,
        projectId: leaves[people.indexOf(person) % leaves.length] ?? parent,
      });
  }

  // 150 tasks across the team, 10 of them this intern's, each with 5 checklist items.
  const leaf = leaves[0] ?? parent;
  for (let i = 0; i < 150; i += 1) {
    const assigneeId = i < 10 ? team.internId : (people[i % people.length] ?? null);
    const taskId = ulid();
    await db()
      .insert(tasks)
      .values({
        id: taskId,
        teamId: team.teamId,
        projectId: i < 10 ? leaf : (leaves[i % leaves.length] ?? leaf),
        title: `Task ${i}`,
        assigneeId,
        createdBy: team.adminId,
        status: i % 3 === 0 ? "done" : "todo",
        dueAt: now + (i - 20) * 3_600_000,
        createdAt: now,
        updatedAt: now,
      });
    if (i < 20) {
      for (let item = 0; item < 5; item += 1) {
        await db()
          .insert(checklistItems)
          .values({
            id: ulid(),
            teamId: team.teamId,
            taskId,
            label: `Item ${item}`,
            sort: item,
          });
      }
    }
  }
  return team;
}

async function measure(memberId: string, paths: string[]) {
  const [member] = await db().select().from(members).where(eq(members.id, memberId));
  if (!member) throw new Error("No such member");
  const session = await newSession({ teamId: member.teamId, memberId }, member.endsOn, Date.now());
  await db().insert(sessions).values(session.row);

  const { database, totals } = meter(env.DB);
  const meteredEnv = { ...env, DB: database } as typeof env;
  const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined };
  for (const path of paths) {
    const res = await app.fetch(
      new Request(`https://tishu.test${path}`, {
        headers: { authorization: `Bearer ${session.token}` },
      }),
      meteredEnv,
      ctx as unknown as ExecutionContext,
    );
    expect(res.status, path).toBe(200);
  }
  return totals;
}

describe("D1 rows read", () => {
  it("one poll makes one statement: the session check, which already has changed_at", async () => {
    const team = await busyTeam();
    const totals = await measure(team.internId, ["/api/changes?since=1"]);
    console.log("ROWS poll", JSON.stringify(totals));
    expect(totals.statements).toBe(1);
    expect(totals.rows).toBeLessThanOrEqual(3);
  });

  it("loading Home stays under 100 rows for an intern on one lab and for an admin", async () => {
    const team = await busyTeam();
    const intern = await measure(team.internId, ["/api/me", "/api/home"]);
    console.log("ROWS home intern on one lab", JSON.stringify(intern));
    expect(intern.rows).toBeLessThan(100);

    const admin = await measure(team.adminId, ["/api/me", "/api/home"]);
    console.log("ROWS home admin", JSON.stringify(admin));
    expect(admin.rows).toBeLessThan(100);

    const alone = await measure(team.internId, ["/api/home"]);
    console.log("ROWS home alone, /api/me being cached", JSON.stringify(alone));

    // Everything Home asks for, now it has a bell and a check-in card.
    const screen = ["/api/me", "/api/home", "/api/notifications/unread", "/api/checkins/today"];
    const full = await measure(team.internId, screen);
    console.log("ROWS whole Home screen, intern on one lab", JSON.stringify(full));
    expect(full.rows).toBeLessThan(100);
    const refetch = await measure(team.internId, screen.slice(1));
    console.log("ROWS Home refetch after a change", JSON.stringify(refetch));
    expect(refetch.rows).toBeLessThan(100);
  });

  it("an intern given the whole tree costs more, because access is worked out per project", async () => {
    const team = await busyTeam();
    const labs = await db().select().from(projects).where(eq(projects.name, "Labs"));
    const top = labs.find((p) => p.teamId === team.teamId);
    if (!top) throw new Error("No Labs");
    await team.grant(team.memberId, top.id);
    const member = await measure(team.memberId, ["/api/me", "/api/home"]);
    console.log("ROWS home member on every lab", JSON.stringify(member));
    expect(member.rows).toBeLessThan(200);
  });

  it("every request the load test makes, per endpoint, for docs/load-report.md", async () => {
    const team = await busyTeam();
    const [task] = await db().select().from(tasks).where(eq(tasks.assigneeId, team.internId));
    if (!task) throw new Error("No task");
    const paths = [
      "/api/me",
      "/api/home",
      "/api/changes?since=1",
      "/api/notifications/unread",
      "/api/notifications",
      "/api/checkins/today",
      "/api/tasks?scope=mine",
      "/api/tasks?scope=everyone",
      `/api/tasks/${task.id}`,
      "/api/search?q=task",
      "/api/prompts",
      "/api/projects/tree",
      "/api/team",
    ];
    for (const path of paths) {
      const { rows, statements } = await measure(team.internId, [path]);
      console.log("ROWS endpoint", path.split("?")[0], JSON.stringify({ rows, statements }));
      expect(rows, path).toBeLessThan(1000);
    }
  });

  it("the Tasks list and tree stay in proportion for a team this size", async () => {
    const team = await busyTeam();
    const list = await measure(team.adminId, ["/api/tasks?scope=everyone"]);
    console.log("ROWS tasks everyone admin", JSON.stringify(list));
    const mine = await measure(team.internId, ["/api/tasks?scope=mine"]);
    console.log("ROWS tasks mine intern", JSON.stringify(mine));
    for (let i = 0; i < 30; i += 1) {
      await as(team.adminId, "/api/tasks", {
        body: { projectId: team.projectA, title: `Zebra ${i}`, details: "Some more words" },
      });
    }
    const found = await measure(team.adminId, ["/api/search?q=zebra"]);
    console.log("ROWS search with 30 matches, admin", JSON.stringify(found));
    expect(found.rows).toBeLessThan(1000);
    const tree = await measure(team.adminId, ["/api/projects/tree"]);
    console.log("ROWS tree admin", JSON.stringify(tree));
    expect(list.rows).toBeLessThan(1000);
    expect(mine.rows).toBeLessThan(300);
    expect(tree.rows).toBeLessThan(1000);
  });
});
