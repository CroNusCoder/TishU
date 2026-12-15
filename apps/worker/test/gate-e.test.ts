import { GALLERY_CATEGORIES } from "@tishu/shared";
import { exports } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { ulid } from "ulid";
import { describe, expect, it } from "vitest";
import { galleryTemplates, openings as openingsTable, tasks, templates } from "../src/db/schema";
import {
  applicantDeclinedEmail,
  trialFeedbackEmail,
  trialInviteEmail,
} from "../src/email/messages";
import { as, call, db, makeTeam, randomIp, signIn } from "./helpers";
import { ROUTES } from "./route-list";

// Gate E (docs/security-gate-e.md): the gaps an outside-eyes review found, each with the test that failed first.

const SAME_ORIGIN = { origin: "https://tishu.test" };

const publicId = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

describe("emails to applicants", () => {
  it("never put the team's own words in the subject, since anyone can type someone's address", () => {
    const teamName = "WIN A FREE PHONE call 555 0100";
    const subjects = [
      trialInviteEmail({
        teamName,
        openingTitle: "Click here",
        appOrigin: "https://tishu.test",
        email: "someone@example.com",
      }).subject,
      trialFeedbackEmail({ teamName, appOrigin: "https://tishu.test", email: "a@example.com" })
        .subject,
      applicantDeclinedEmail({ teamName, openingTitle: "Click here" }).subject,
    ];
    for (const subject of subjects) {
      expect(subject).not.toContain("PHONE");
      expect(subject).not.toContain("Click");
    }
  });
});

describe("gallery reports", () => {
  it("count once per address per listing per day, however often it's sent", async () => {
    const team = await makeTeam();
    const id = ulid();
    const pid = publicId();
    await db().insert(galleryTemplates).values({
      id,
      teamId: team.teamId,
      publicId: pid,
      title: "Listed",
      category: GALLERY_CATEGORIES[0],
      summary: "A summary",
      kind: "template",
      steps: [],
      status: "approved",
      createdAt: Date.now(),
    });
    const report = (ip: string) =>
      call(`/api/public/gallery/${pid}/report`, {
        method: "POST",
        body: {},
        headers: { ...SAME_ORIGIN, "cf-connecting-ip": ip },
      });
    for (let i = 0; i < 5; i += 1) expect((await report("203.0.113.40")).status).toBe(200);
    expect((await report("203.0.113.41")).status).toBe(200);
    const [row] = await db().select().from(galleryTemplates).where(eq(galleryTemplates.id, id));
    expect(row?.reports).toBe(2);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The sweeps: every route in the reviewed list, tried by people who must not get through.

type Json = Record<string, unknown>;

/** The id in a create answer, at the top or one level down ({ id } or { task: { id } }). */
function idOf(body: Json): string {
  if (typeof body.id === "string") return body.id;
  for (const value of Object.values(body)) {
    if (value && typeof value === "object" && typeof (value as Json).id === "string") {
      return (value as Json).id as string;
    }
  }
  throw new Error(`no id in ${Object.keys(body).join(", ")}`);
}

async function made(res: Response) {
  expect(res.status, await res.clone().text()).toBe(201);
  return idOf((await res.json()) as Json);
}

/** One of each kind of thing a route can name, all in project B where they belong to a project. */
async function teamWithThings() {
  const team = await makeTeam("Other team");
  const guest = await team.addMember("Guest", "guest");
  const task = await made(
    await as(team.adminId, "/api/tasks", { body: { projectId: team.projectB, title: "Theirs" } }),
  );
  const guide = await made(
    await as(team.adminId, "/api/guides", {
      body: { projectId: team.projectB, title: "Their guide", body: "Words." },
    }),
  );
  const prompt = await made(
    await as(team.adminId, "/api/prompts", { body: { title: "Their prompt", body: "Write it" } }),
  );
  const capture = await made(
    await as(team.adminId, "/api/captures", { body: { title: "Their idea", details: "" } }),
  );
  const view = await made(
    await as(team.adminId, "/api/views", {
      body: { name: "Their view", layout: "board", filters: {} },
    }),
  );
  const opening = await made(
    await as(team.adminId, "/api/hiring/openings", { body: { title: "Their opening" } }),
  );
  const share = (await (
    await as(team.adminId, "/api/share-links", { body: { projectId: team.projectB } })
  ).json()) as { token: string; link: { id: string } };
  const template = ulid();
  await db()
    .insert(templates)
    .values({
      id: template,
      teamId: team.teamId,
      title: "Their template",
      steps: [{ dayOffset: 0, title: "Step", description: "" }],
      createdBy: team.adminId,
      createdAt: Date.now(),
    });
  /** Which id stands in for a route's parameter, by the route's first two path parts. */
  const byPrefix: Record<string, string> = {
    "tasks/:id": task,
    "projects/:id": team.projectB,
    "members/:id": team.internId,
    "prompts/:id": prompt,
    "guides/:id": guide,
    "templates/:id": template,
    "views/:id": view,
    "captures/:id": capture,
    "share-links/:id": share.link.id,
    "hiring/openings": opening,
    "handover/:memberId": team.internId,
    "skills/people": team.internId,
  };
  return { team, guest, task, shareToken: share.token, byPrefix };
}

const objectRoutes = (byPrefix: Record<string, string>) =>
  Object.entries(ROUTES)
    .filter(([key, row]) => row.access === "session" && !key.startsWith("ALL "))
    .map(([key]) => key.split(" ") as [string, string])
    .flatMap(([method, path]) => {
      const id = byPrefix[path.split("/").slice(2, 4).join("/")];
      if (id === undefined || !path.includes(":")) return [];
      // Every parameter gets the other team's id; a second one (a version number, say) gets 1.
      let first = true;
      const filled = path.replace(/:[a-zA-Z]+/g, () => {
        const value = first ? id : "1";
        first = false;
        return value;
      });
      return [[method, filled] as const];
    });

const ok = (status: number) => status >= 200 && status < 300;

describe("another team's things", () => {
  it("can't be read or changed by another team's owner, by any route that names them", async () => {
    const theirs = await teamWithThings();
    const ours = await makeTeam("Our team");
    const routes = objectRoutes(theirs.byPrefix);
    expect(routes.length).toBeGreaterThanOrEqual(50);
    const through: string[] = [];
    const notFound: string[] = [];
    for (const [method, path] of routes) {
      const res = await as(ours.adminId, path, {
        method,
        ...(["POST", "PUT", "PATCH"].includes(method) && { body: {} }),
      });
      if (ok(res.status) || res.status >= 500) through.push(`${method} ${path} ${res.status}`);
      // A read or a delete has no body to refuse, so it must say "not found". A write may refuse the empty body
      // first, with 400, before it looks anything up.
      if (res.status !== 404 && (["GET", "DELETE"].includes(method) || res.status !== 400)) {
        notFound.push(`${method} ${path} ${res.status}`);
      }
    }
    expect(through).toEqual([]);
    expect(notFound).toEqual([]);
    const [task] = await db().select().from(tasks).where(eq(tasks.id, theirs.task));
    expect(task?.title).toBe("Theirs");
  }, 120_000);

  it("can't be reached by a guest or a member who wasn't given project B", async () => {
    const theirs = await teamWithThings();
    const projectScoped = {
      "tasks/:id": theirs.byPrefix["tasks/:id"] ?? "",
      "projects/:id": theirs.team.projectB,
    };
    const routes = objectRoutes(projectScoped);
    expect(routes.length).toBeGreaterThan(10);
    const through: string[] = [];
    for (const who of [theirs.guest, theirs.team.internId]) {
      for (const [method, path] of routes) {
        const res = await as(who, path, {
          method,
          ...(["POST", "PUT", "PATCH"].includes(method) && { body: {} }),
        });
        if (ok(res.status) || res.status >= 500) through.push(`${method} ${path} ${res.status}`);
      }
    }
    expect(through).toEqual([]);
  }, 120_000);

  it("a share link or a trial pass is never a session, on any signed-in route", async () => {
    const theirs = await teamWithThings();
    const sessionRoutes = Object.entries(ROUTES)
      .filter(([key, row]) => row.access === "session" && !key.startsWith("ALL "))
      .map(([key]) => key.split(" ") as [string, string]);
    const through: string[] = [];
    for (const [method, path] of sessionRoutes) {
      const filled = path.replace(/:[a-zA-Z]+/g, () => ulid());
      const tries: Record<string, string>[] = [
        { authorization: `Bearer ${theirs.shareToken}` },
        { cookie: `tishu_trial=${theirs.shareToken}` },
      ];
      for (const headers of tries) {
        const res = await call(filled, {
          method,
          headers: { ...SAME_ORIGIN, ...headers },
          ...(["POST", "PUT", "PATCH"].includes(method) && { body: {} }),
        });
        if (res.status !== 401) through.push(`${method} ${path} ${res.status}`);
      }
    }
    expect(through).toEqual([]);
  }, 120_000);
});

describe("bad input", () => {
  it("never makes any write route fail on our side, whatever the body", async () => {
    const team = await makeTeam();
    const writes = Object.entries(ROUTES)
      .filter(([key, row]) => row.access !== "operator" && /^(POST|PUT|PATCH) /.test(key))
      .map(([key]) => key.split(" ") as [string, string]);
    expect(writes.length).toBeGreaterThan(80);
    const bodies = [
      "not json",
      "null",
      "[]",
      '"a string"',
      "12345678901234567890",
      '{"__proto__":{"admin":true},"constructor":{"prototype":{"x":1}}}',
      JSON.stringify(
        Array.from({ length: 60 }).reduce<unknown>((inner) => ({ a: inner }), { a: 1 }),
      ),
      JSON.stringify({ title: "x".repeat(20_000), projectId: [1, 2], id: { $ne: null } }),
    ];
    let token = (await signIn(team.adminId)).token;
    let used = 0;
    const failures: string[] = [];
    for (const [method, path] of writes) {
      const filled = path.replace(/:[a-zA-Z]+/g, () => ulid()).replace("/*", "/x");
      for (const body of bodies) {
        if (used >= 250) {
          token = (await signIn(team.adminId)).token;
          used = 0;
        }
        used += 1;
        const res = await exports.default.fetch(`https://tishu.test${filled}`, {
          method,
          redirect: "manual",
          headers: {
            "cf-connecting-ip": randomIp(),
            "content-type": "application/json",
            origin: "https://tishu.test",
            authorization: `Bearer ${token}`,
          },
          body,
        });
        if (res.status >= 500) failures.push(`${method} ${path} <- ${body.slice(0, 30)}`);
      }
    }
    expect(failures).toEqual([]);
  }, 300_000);
});

// ---------------------------------------------------------------------------------------------------------------
// Public answers: nothing that identifies a person or a team's insides, at any depth.

const FORBIDDEN_KEYS = [
  "teamId",
  "team_id",
  "memberId",
  "userId",
  "email",
  "tokenHash",
  "passcodeHash",
  "passcodeSalt",
  "ip",
  "submittedBy",
  "createdBy",
  "assigneeId",
];

/** Keys whose value is a string (an id or an address); a yes/no flag such as `email: true` is fine. */
function keysDeep(value: unknown, into: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) for (const item of value) keysDeep(item, into);
  else if (value && typeof value === "object") {
    for (const [key, inner] of Object.entries(value)) {
      if (typeof inner === "string") into.add(key);
      keysDeep(inner, into);
    }
  }
  return into;
}

describe("public answers", () => {
  it("carry none of the keys that identify people or a team's insides", async () => {
    const theirs = await teamWithThings();
    const [opening] = await db()
      .select()
      .from(openingsTable)
      .where(eq(openingsTable.teamId, theirs.team.teamId));
    const pid = publicId();
    await db()
      .insert(galleryTemplates)
      .values({
        id: ulid(),
        teamId: theirs.team.teamId,
        publicId: pid,
        title: "Listed",
        category: GALLERY_CATEGORIES[0],
        summary: "A summary",
        kind: "template",
        steps: [{ title: "One", description: "", checklist: [] }] as never,
        status: "approved",
        submittedBy: theirs.team.adminId,
        createdAt: Date.now(),
      });
    const pages = [
      "/api/health",
      "/api/status",
      "/api/auth/options",
      `/api/public/share/${theirs.shareToken}`,
      `/api/public/openings/${opening?.publicId ?? ""}`,
      "/api/public/gallery",
      `/api/public/gallery/${pid}`,
    ];
    for (const page of pages) {
      const res = await call(page);
      expect(res.status, page).toBe(200);
      const text = await res.text();
      const keys = keysDeep(JSON.parse(text));
      expect(
        FORBIDDEN_KEYS.filter((key) => keys.has(key)),
        page,
      ).toEqual([]);
      // Nor the team's or its people's ids, nor anything shaped like an email address, under any name.
      for (const id of [theirs.team.teamId, theirs.team.adminId, theirs.team.internId]) {
        expect(text, page).not.toContain(id);
      }
      expect(text, page).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
    }
  });
});
