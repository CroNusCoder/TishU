import { meResponseSchema } from "@tishu/shared";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { buildBootstrap, ownerEmailStatements, parseBootstrapArgs } from "../src/db/bootstrap";
import { members, sessions, teams } from "../src/db/schema";
import { call, db, signIn } from "./helpers";
import { bearer, googleSignIn } from "./google";

const run = (statements: string[]) =>
  env.DB.batch(statements.map((statement) => env.DB.prepare(statement)));

describe("buildBootstrap", () => {
  // Storage is shared within this file, and team slugs are unique, so each team that is saved needs its own name.
  const build = (teamName: string, ownerEmail: string) =>
    buildBootstrap({
      teamName,
      ownerName: "Owner",
      ownerEmail,
      timeZone: "Asia/Kolkata",
      now: Date.now(),
    });

  it("makes no code or secret of any kind", () => {
    const sql = build("Kovaan", "owner@example.com").join("\n");
    expect(sql).not.toMatch(/member_codes|code_hash/);
    expect(sql).toContain("'owner@example.com'");
  });

  it("invites the owner by their Google address, normalised", async () => {
    await run(build("Kovaan", "  Founder@Example.com "));
    const [owner] = await db()
      .select()
      .from(members)
      .where(eq(members.email, "founder@example.com"));
    expect(owner).toMatchObject({ name: "Owner", role: "owner", status: "invited", userId: null });

    const { session, location } = await googleSignIn("founder@example.com");
    expect(location).toBe("/welcome");
    const res = await call("/api/me", { headers: bearer(session ?? "") });
    const body = meResponseSchema.parse(await res.json());
    expect(body.member).toMatchObject({ name: "Owner", role: "owner" });
    expect(body.team).toEqual({ name: "Kovaan", timezone: "Asia/Kolkata" });
  });

  it("gives the team a slug and task prefix from its name, and the timezone it's given", async () => {
    await run(build("Acme Robotics", "acme@example.com"));
    const team = await env.DB.prepare(
      "SELECT slug, task_prefix, timezone FROM teams WHERE name = 'Acme Robotics'",
    ).first();
    expect(team).toEqual({ slug: "acme-robotics", task_prefix: "ACM", timezone: "Asia/Kolkata" });

    await run(
      buildBootstrap({
        teamName: "Berlin Works",
        ownerName: "Owner",
        ownerEmail: "berlin@example.com",
        timeZone: "Europe/Berlin",
        now: Date.now(),
      }),
    );
    const berlin = await env.DB.prepare(
      "SELECT timezone FROM teams WHERE name = 'Berlin Works'",
    ).first();
    expect(berlin).toEqual({ timezone: "Europe/Berlin" });

    // The app reads it from /api/me, so forms and lists use Berlin time.
    const { session } = await googleSignIn("berlin@example.com");
    const res = await call("/api/me", { headers: bearer(session ?? "") });
    expect(meResponseSchema.parse(await res.json()).team.timezone).toBe("Europe/Berlin");
  });

  it("--set-owner-email moves the owner to a new address and signs them out", async () => {
    await run(build("Lost Labs", "lost@example.com"));
    const [owner] = await db().select().from(members).where(eq(members.email, "lost@example.com"));
    if (!owner) throw new Error("No owner");
    await signIn(owner.id);

    await run(
      ownerEmailStatements(
        { teamId: owner.teamId, ownerId: owner.id },
        "New@Example.com",
        Date.now(),
      ),
    );

    const [after] = await db().select().from(members).where(eq(members.id, owner.id));
    expect(after).toMatchObject({ email: "new@example.com", status: "invited", userId: null });
    expect(await db().select().from(sessions).where(eq(sessions.memberId, owner.id))).toEqual([]);
    expect((await googleSignIn("lost@example.com")).location).toMatch(/error=not_invited/);
    expect((await googleSignIn("new@example.com")).session).toBeDefined();
    const [team] = await db().select().from(teams).where(eq(teams.id, owner.teamId));
    expect(team?.name).toBe("Lost Labs");
  });
});

describe("parseBootstrapArgs", () => {
  const email = ["--email", "owner@example.com"];

  it("needs staging or production", () => {
    expect(parseBootstrapArgs(["--env", "staging", ...email]).env).toBe("staging");
    expect(parseBootstrapArgs(["--", "--env", "production", ...email]).env).toBe("production");
    for (const args of [
      email,
      ["--env", ...email],
      ["--env", "local", ...email],
      ["--env", "--set-owner-email"],
    ]) {
      expect(() => parseBootstrapArgs(args)).toThrow();
    }
  });

  it("needs the owner's email, and it has to look like one", () => {
    expect(() => parseBootstrapArgs(["--env", "staging"])).toThrow(/--email/);
    expect(() => parseBootstrapArgs(["--env", "staging", "--email", "not-an-email"])).toThrow(
      /--email/,
    );
  });

  it("takes the team's timezone, and refuses one that isn't real", () => {
    expect(
      parseBootstrapArgs(["--env", "staging", ...email, "--timezone", "America/New_York"]).timeZone,
    ).toBe("America/New_York");
    expect(() =>
      parseBootstrapArgs(["--env", "staging", ...email, "--timezone", "Mars/Olympus"]),
    ).toThrow(/--timezone/);
    expect(parseBootstrapArgs(["--env", "staging", ...email, "--team", "Acme"]).teamName).toBe(
      "Acme",
    );
  });

  it("refuses anything it doesn't know", () => {
    expect(() => parseBootstrapArgs(["--env", "staging", ...email, "--force"])).toThrow(/Unknown/);
    expect(() => parseBootstrapArgs(["--env", "staging", ...email, "--reissue"])).toThrow(
      /Unknown/,
    );
    expect(() => parseBootstrapArgs(["staging"])).toThrow(/Unknown/);
  });

  it("defaults the names, and only changes the owner's address when asked", () => {
    expect(parseBootstrapArgs(["--env", "staging", "--email", " Owner@Example.com"])).toEqual({
      env: "staging",
      teamName: "Kovaan",
      ownerName: "Owner",
      ownerEmail: "owner@example.com",
      timeZone: "Asia/Kolkata",
      setOwnerEmail: false,
    });
    expect(
      parseBootstrapArgs(["--env", "staging", ...email, "--set-owner-email"]).setOwnerEmail,
    ).toBe(true);
  });
});
