import { expect } from "vitest";
import { env, exports } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { monotonicFactory } from "ulid";
import { createMemberCode } from "../src/auth/member-codes";
import { newSession } from "../src/auth/sessions";
import { getDb } from "../src/db/client";
import { memberCodes, members, projectAccess, projects, sessions, teams } from "../src/db/schema";

export const db = () => getDb(env);

/** Everything in makeTeam shares a createdAt, so lists fall back to the id. Two plain ULIDs from the same millisecond sort at random. */
const ulid = monotonicFactory();

type Role = "admin" | "member" | "intern";

/** A team with an admin, a member, an intern and two projects. Storage is shared within a file, so names are unique. */
export async function makeTeam(teamName = "Team") {
  const now = Date.now();
  const teamId = ulid();
  const teamCode = `${teamName.toUpperCase()}-${ulid().slice(-8)}`;
  await db()
    .insert(teams)
    .values({ id: teamId, name: teamName, teamCode, changedAt: now, createdAt: now });

  const addMember = async (
    name: string,
    role: Role,
    status: "invited" | "active" | "revoked" = "active",
    endsOn: number | null = null,
  ) => {
    const id = ulid();
    await db().insert(members).values({ id, teamId, name, role, status, endsOn, createdAt: now });
    return id;
  };
  const addProject = async (name: string, parentId: string | null = null) => {
    const id = ulid();
    await db().insert(projects).values({ id, teamId, name, parentId, createdAt: now });
    return id;
  };
  const grant = (memberId: string, projectId: string) =>
    db().insert(projectAccess).values({ teamId, memberId, projectId });

  /** A valid code for this member, as if an admin had just made it. */
  const codeFor = async (memberId: string, hours = 48, at = now) => {
    const code = await createMemberCode(env.CODE_PEPPER, { teamId, memberId }, at, hours);
    await db().insert(memberCodes).values(code.row);
    return code.code;
  };

  const adminId = await addMember("Admin", "admin");
  const memberId = await addMember("Member", "member");
  const internId = await addMember("Intern", "intern");
  const projectA = await addProject("Project A");
  const projectB = await addProject("Project B");
  await grant(internId, projectA);

  return {
    teamId,
    teamCode,
    adminId,
    memberId,
    internId,
    projectA,
    projectB,
    addMember,
    addProject,
    grant,
    codeFor,
  };
}

export type Options = { method?: string; body?: unknown; headers?: Record<string, string> };

export function call(path: string, { method, body, headers }: Options = {}) {
  return exports.default.fetch(`https://tishu.test${path}`, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    headers: {
      ...(body !== undefined && { "content-type": "application/json" }),
      ...headers,
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
}

/** Starts a real session for a member and returns its token. */
export async function signIn(memberId: string) {
  const [member] = await db().select().from(members).where(eq(members.id, memberId));
  if (!member) throw new Error("No such member");
  const session = await newSession({ teamId: member.teamId, memberId }, member.endsOn, Date.now());
  await db().insert(sessions).values(session.row);
  return session;
}

const tokens = new Map<string, string>();

/** Calls the API as a member, using a Bearer token. */
export async function as(memberId: string, path: string, options: Options = {}) {
  let token = tokens.get(memberId);
  if (!token) {
    token = (await signIn(memberId)).token;
    tokens.set(memberId, token);
  }
  return call(path, {
    ...options,
    headers: { ...options.headers, authorization: `Bearer ${token}` },
  });
}

/** An error reply as step 1.04 shapes it: the code, a plain-words message and the request id. */
export function errorBody(error: string) {
  return { error, message: expect.any(String), requestId: expect.stringMatching(/^[a-z0-9]{8}$/) };
}
