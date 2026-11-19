import { joinResponseSchema, normalizeMemberCode } from "@tishu/shared";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { hashMemberCode } from "../src/auth/member-codes";
import { adminCodeStatements, buildBootstrap, parseBootstrapArgs } from "../src/db/bootstrap";
import { members, teams } from "../src/db/schema";
import { call, db } from "./helpers";

const run = (statements: string[]) =>
  env.DB.batch(statements.map((statement) => env.DB.prepare(statement)));

describe("buildBootstrap", () => {
  // Storage is shared within this file, and team slugs are unique, so each team that is saved needs its own name.
  const build = (teamName = "Kovaan") =>
    buildBootstrap({
      teamName,
      adminName: "Owner",
      pepper: env.CODE_PEPPER,
      now: Date.now(),
    });

  it("makes a team code like KOVAAN-4821 and a one-time admin code", async () => {
    const { teamCode, memberCode } = await build();
    expect(teamCode).toMatch(/^KOVAAN-\d{4}$/);
    expect(normalizeMemberCode(memberCode)).not.toBeNull();
  });

  it("stores only the hash of the admin code", async () => {
    const { statements, memberCode } = await build();
    const sql = statements.join("\n");
    const normalized = normalizeMemberCode(memberCode) ?? "";
    expect(sql).not.toContain(memberCode);
    expect(sql).not.toContain(normalized);
    expect(sql).toContain(await hashMemberCode(env.CODE_PEPPER, normalized));
  });

  it("creates an admin who can really join and is then active", async () => {
    const { statements, teamCode, memberCode } = await build();
    await run(statements);
    const res = await call("/api/join", {
      body: { teamCode, memberCode },
      headers: { "cf-connecting-ip": "198.51.100.1" },
    });
    expect(res.status).toBe(200);
    const body = joinResponseSchema.parse(await res.json());
    expect(body.member).toMatchObject({ name: "Owner", role: "admin" });
    expect(body.team.name).toBe("Kovaan");
    const again = await call("/api/join", {
      body: { teamCode, memberCode },
      headers: { "cf-connecting-ip": "198.51.100.2" },
    });
    expect(again.status).toBe(401);
  });

  it("gives the team a slug and task prefix from its name", async () => {
    const { statements } = await build("Acme Robotics");
    await run(statements);
    const team = await env.DB.prepare(
      "SELECT slug, task_prefix, timezone FROM teams WHERE name = 'Acme Robotics'",
    ).first();
    expect(team).toEqual({ slug: "acme-robotics", task_prefix: "ACM", timezone: "Asia/Kolkata" });
  });

  it("the --reissue statements stop older codes and make a working new one", async () => {
    const { statements, teamCode, memberCode } = await build("Reissue Labs");
    await run(statements);
    const [team] = await db().select().from(teams).where(eq(teams.teamCode, teamCode));
    const admins = await db().select().from(members);
    const admin = admins.find((m) => m.teamId === team?.id && m.role === "admin");
    if (!admin) throw new Error("No admin");

    const fresh = await adminCodeStatements(
      { teamId: admin.teamId, adminId: admin.id },
      env.CODE_PEPPER,
      Date.now(),
    );
    await run(fresh.statements);

    const join = (code: string, ip: string) =>
      call("/api/join", {
        body: { teamCode, memberCode: code },
        headers: { "cf-connecting-ip": ip },
      });
    expect((await join(memberCode, "198.51.100.3")).status).toBe(401);
    expect((await join(fresh.memberCode, "198.51.100.4")).status).toBe(200);
  });
});

describe("parseBootstrapArgs", () => {
  it("needs staging or production", () => {
    expect(parseBootstrapArgs(["--env", "staging"]).env).toBe("staging");
    expect(parseBootstrapArgs(["--", "--env", "production"]).env).toBe("production");
    for (const args of [[], ["--env"], ["--env", "local"], ["--env", "--reissue"]]) {
      expect(() => parseBootstrapArgs(args)).toThrow();
    }
  });

  it("refuses anything it doesn't know", () => {
    expect(() => parseBootstrapArgs(["--env", "staging", "--force"])).toThrow(/Unknown/);
    expect(() => parseBootstrapArgs(["staging"])).toThrow(/Unknown/);
  });

  it("defaults the names, and only reissues when asked", () => {
    expect(parseBootstrapArgs(["--env", "staging"])).toEqual({
      env: "staging",
      teamName: "Kovaan",
      adminName: "Owner",
      reissue: false,
    });
    expect(parseBootstrapArgs(["--env", "staging", "--reissue"]).reissue).toBe(true);
  });
});
