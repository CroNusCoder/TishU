import {
  CODE_ALPHABET,
  listMembersResponseSchema,
  memberCodeResponseSchema,
  normalizeMemberCode,
} from "@tishu/shared";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { consumeMemberCode, hashMemberCode } from "../src/auth/member-codes";
import {
  auditLog,
  memberCodes,
  members,
  projectAccess,
  pushSubscriptions,
  sessions,
} from "../src/db/schema";
import app from "../src/index";
import { call, db, makeTeam, type Options } from "./helpers";

const HOUR = 60 * 60 * 1000;

const as = (memberId: string, path: string, options: Options = {}) =>
  call(path, { ...options, headers: { ...options.headers, "x-dev-member-id": memberId } });

async function addMember(adminId: string, body: Record<string, unknown>) {
  const res = await as(adminId, "/api/members", {
    body: { name: "New Person", role: "intern", ...body },
  });
  expect(res.status).toBe(201);
  return memberCodeResponseSchema.parse(await res.json());
}

const normalize = (code: string) => {
  const normalized = normalizeMemberCode(code);
  if (!normalized) throw new Error(`Bad code: ${code}`);
  return normalized;
};

describe("member codes", () => {
  it("are 8 characters from the 31-letter alphabet, shown as XXXX-XXXX", async () => {
    const team = await makeTeam();
    for (let i = 0; i < 20; i++) {
      const { code } = await addMember(team.adminId, {});
      expect(code).toMatch(new RegExp(`^[${CODE_ALPHABET}]{4}-[${CODE_ALPHABET}]{4}$`));
    }
  });

  it("are stored only as an HMAC with the pepper", async () => {
    const team = await makeTeam();
    const { code, member } = await addMember(team.adminId, {});
    const [row] = await db().select().from(memberCodes).where(eq(memberCodes.memberId, member.id));
    expect(row?.codeHash).toBe(await hashMemberCode(env.CODE_PEPPER, normalize(code)));
    expect(row?.codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain(normalize(code));
    expect(JSON.stringify(row)).not.toContain(code);
    expect(await hashMemberCode("other-pepper", normalize(code))).not.toBe(row?.codeHash);
  });

  it("never appear in the member list, which only says when one expires", async () => {
    const team = await makeTeam();
    const { code, expiresAt, member } = await addMember(team.adminId, {});
    const res = await as(team.adminId, "/api/members");
    const text = await res.text();
    expect(text).not.toContain(code);
    expect(text).not.toContain(normalize(code));
    const list = listMembersResponseSchema.parse(JSON.parse(text));
    expect(list.members.find((m) => m.id === member.id)?.codeExpiresAt).toBe(expiresAt);
  });

  it("expire in 48 hours by default, or the chosen time", async () => {
    const team = await makeTeam();
    const before = Date.now();
    const byDefault = await addMember(team.adminId, {});
    expect(byDefault.expiresAt).toBeGreaterThanOrEqual(before + 48 * HOUR);
    expect(byDefault.expiresAt).toBeLessThanOrEqual(Date.now() + 48 * HOUR);
    const week = await addMember(team.adminId, { codeExpiresInHours: 168 });
    expect(week.expiresAt).toBeGreaterThanOrEqual(before + 168 * HOUR);
  });

  it("work before they expire and not after", async () => {
    const team = await makeTeam();
    const { code, expiresAt, member } = await addMember(team.adminId, {});
    const late = await consumeMemberCode(
      db(),
      env.CODE_PEPPER,
      team.teamId,
      normalize(code),
      expiresAt,
    );
    expect(late).toBeNull();
    const inTime = await consumeMemberCode(
      db(),
      env.CODE_PEPPER,
      team.teamId,
      normalize(code),
      expiresAt - 1,
    );
    expect(inTime).toBe(member.id);
  });

  it("are single use", async () => {
    const team = await makeTeam();
    const { code, member } = await addMember(team.adminId, {});
    const use = () =>
      consumeMemberCode(db(), env.CODE_PEPPER, team.teamId, normalize(code), Date.now());
    expect(await use()).toBe(member.id);
    expect(await use()).toBeNull();
  });

  it("can't be used twice at the same moment", async () => {
    const team = await makeTeam();
    const { code } = await addMember(team.adminId, {});
    const use = () =>
      consumeMemberCode(db(), env.CODE_PEPPER, team.teamId, normalize(code), Date.now());
    const results = await Promise.all([use(), use(), use()]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("don't work for another team", async () => {
    const team = await makeTeam();
    const other = await makeTeam();
    const { code } = await addMember(team.adminId, {});
    const result = await consumeMemberCode(
      db(),
      env.CODE_PEPPER,
      other.teamId,
      normalize(code),
      Date.now(),
    );
    expect(result).toBeNull();
  });
});

describe("regenerate", () => {
  it("issues a new code and stops the old one", async () => {
    const team = await makeTeam();
    const first = await addMember(team.adminId, {});
    const res = await as(team.adminId, `/api/members/${first.member.id}/code`, { body: {} });
    expect(res.status).toBe(200);
    const second = memberCodeResponseSchema.parse(await res.json());
    expect(second.code).not.toBe(first.code);
    const use = (code: string) =>
      consumeMemberCode(db(), env.CODE_PEPPER, team.teamId, normalize(code), Date.now());
    expect(await use(first.code)).toBeNull();
    expect(await use(second.code)).toBe(first.member.id);
  });

  it("brings a revoked member back to invited", async () => {
    const team = await makeTeam();
    const { member } = await addMember(team.adminId, {});
    await as(team.adminId, `/api/members/${member.id}/revoke`, { body: {} });
    const res = await as(team.adminId, `/api/members/${member.id}/code`, { body: {} });
    expect(memberCodeResponseSchema.parse(await res.json()).member.status).toBe("invited");
  });
});

describe("revoke", () => {
  it("removes sessions, push subscriptions and unused codes", async () => {
    const team = await makeTeam();
    const { code, member } = await addMember(team.adminId, {});
    const now = Date.now();
    await db()
      .insert(sessions)
      .values({
        id: "s1",
        teamId: team.teamId,
        memberId: member.id,
        tokenHash: "h",
        lastSeenAt: now,
        expiresAt: now + HOUR,
        createdAt: now,
      });
    await db().insert(pushSubscriptions).values({
      id: "p1",
      teamId: team.teamId,
      memberId: member.id,
      sessionId: "s1",
      platform: "web",
      createdAt: now,
    });

    const res = await as(team.adminId, `/api/members/${member.id}/revoke`, { body: {} });
    expect(res.status).toBe(200);

    expect(await db().select().from(sessions).where(eq(sessions.memberId, member.id))).toEqual([]);
    expect(
      await db().select().from(pushSubscriptions).where(eq(pushSubscriptions.memberId, member.id)),
    ).toEqual([]);
    const [row] = await db().select().from(members).where(eq(members.id, member.id));
    expect(row?.status).toBe("revoked");
    expect(
      await consumeMemberCode(db(), env.CODE_PEPPER, team.teamId, normalize(code), Date.now()),
    ).toBeNull();
  });

  it("refuses to revoke the last active admin", async () => {
    const team = await makeTeam();
    const res = await as(team.adminId, `/api/members/${team.adminId}/revoke`, { body: {} });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "last_admin" });
  });

  it("allows revoking an admin when another remains", async () => {
    const team = await makeTeam();
    const second = await team.addMember("Second admin", "admin");
    const res = await as(team.adminId, `/api/members/${second}/revoke`, { body: {} });
    expect(res.status).toBe(200);
  });
});

describe("permissions", () => {
  it.each(["memberId", "internId"] as const)("%s gets 403 on every admin route", async (who) => {
    const team = await makeTeam();
    const actor = team[who];
    const requests: [string, Options][] = [
      ["/api/members", {}],
      ["/api/members/options", {}],
      ["/api/members", { body: { name: "X", role: "intern" } }],
      [`/api/members/${team.internId}/code`, { body: {} }],
      [`/api/members/${team.internId}/revoke`, { body: {} }],
    ];
    for (const [path, options] of requests) {
      const res = await as(actor, path, options);
      expect(res.status, path).toBe(403);
    }
  });

  it("the dev sign-in refuses to run outside local", async () => {
    const team = await makeTeam();
    for (const ENVIRONMENT of ["staging", "production", "", "LOCAL"]) {
      const res = await app.fetch(
        new Request("https://tishu.test/api/members", {
          headers: { "x-dev-member-id": team.adminId },
        }),
        { ...env, ENVIRONMENT },
      );
      expect(res.status, ENVIRONMENT).toBe(401);
    }
  });
});

describe("other teams", () => {
  it("an admin gets 404 regenerating or revoking another team's member", async () => {
    const team = await makeTeam();
    const other = await makeTeam();
    for (const action of ["code", "revoke"]) {
      const res = await as(team.adminId, `/api/members/${other.internId}/${action}`, { body: {} });
      expect(res.status).toBe(404);
    }
    const [row] = await db().select().from(members).where(eq(members.id, other.internId));
    expect(row?.status).toBe("active");
  });

  it("an admin can't give access to another team's project", async () => {
    const team = await makeTeam();
    const other = await makeTeam();
    const res = await as(team.adminId, "/api/members", {
      body: { name: "X", role: "intern", projectIds: [team.projectA, other.projectA] },
    });
    expect(res.status).toBe(400);
  });

  it("the list and options show only this team", async () => {
    const team = await makeTeam();
    const other = await makeTeam("Elsewhere");
    const list = listMembersResponseSchema.parse(
      await (await as(team.adminId, "/api/members")).json(),
    );
    expect(list.members.map((m) => m.id)).not.toContain(other.adminId);
    const options = await (await as(team.adminId, "/api/members/options")).text();
    expect(options).not.toContain(other.projectA);
    expect(options).not.toContain(other.teamCode);
  });
});

describe("audit log", () => {
  const entries = (teamId: string, target: string) =>
    db()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.teamId, teamId), eq(auditLog.target, target)));

  it("records add, regenerate and revoke with who and when", async () => {
    const team = await makeTeam();
    const before = Date.now();
    const { member } = await addMember(team.adminId, {});
    await as(team.adminId, `/api/members/${member.id}/code`, { body: {} });
    await as(team.adminId, `/api/members/${member.id}/revoke`, { body: {} });
    const rows = await entries(team.teamId, member.id);
    expect(rows.map((r) => r.action)).toEqual([
      "member.added",
      "code.regenerated",
      "member.revoked",
    ]);
    for (const row of rows) {
      expect(row.actorId).toBe(team.adminId);
      expect(row.at).toBeGreaterThanOrEqual(before);
    }
  });

  it("writes nothing when the request fails", async () => {
    const team = await makeTeam();
    await as(team.memberId, `/api/members/${team.internId}/revoke`, { body: {} });
    expect(await entries(team.teamId, team.internId)).toEqual([]);
  });
});

describe("add member", () => {
  it("saves the details and project access", async () => {
    const team = await makeTeam();
    const { member } = await addMember(team.adminId, {
      name: "  Meghana Reddy ",
      email: "m@example.com",
      endsOn: "2099-01-31",
      projectIds: [team.projectA, team.projectB, team.projectA],
    });
    expect(member).toMatchObject({
      name: "Meghana Reddy",
      email: "m@example.com",
      role: "intern",
      status: "invited",
      endsOn: Date.UTC(2099, 0, 31, 18, 29, 59, 999),
      deviceCount: 0,
    });
    expect(member.projects.map((p) => p.id).sort()).toEqual([team.projectA, team.projectB].sort());
  });

  it("gives admins no per-project rows, since they see everything", async () => {
    const team = await makeTeam();
    const { member } = await addMember(team.adminId, {
      role: "admin",
      projectIds: [team.projectA],
    });
    expect(
      await db().select().from(projectAccess).where(eq(projectAccess.memberId, member.id)),
    ).toEqual([]);
  });

  it.each([
    [{ name: "" }],
    [{ role: "owner" }],
    [{ endsOn: "2001-01-01" }],
    [{ endsOn: "not-a-date" }],
    [{ codeExpiresInHours: 1 }],
  ])("rejects %j", async (body) => {
    const team = await makeTeam();
    const res = await as(team.adminId, "/api/members", {
      body: { name: "X", role: "intern", ...body },
    });
    expect(res.status).toBe(400);
  });

  it("rejects invalid JSON", async () => {
    const team = await makeTeam();
    const res = await call("/api/members", {
      method: "POST",
      headers: { "x-dev-member-id": team.adminId, "content-type": "application/json" },
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "bad_json" });
  });

  it("offers leaf projects as options, not the branches above them", async () => {
    const team = await makeTeam();
    const branch = await team.addProject("Branch");
    const leaf = await team.addProject("Leaf", branch);
    const options = (await (await as(team.adminId, "/api/members/options")).json()) as {
      projects: { id: string }[];
    };
    const ids = options.projects.map((p) => p.id);
    expect(ids).toContain(leaf);
    expect(ids).not.toContain(branch);
  });
});
