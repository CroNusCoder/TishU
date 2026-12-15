import { expect } from "vitest";
import { env, exports } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { monotonicFactory } from "ulid";
import { newSession } from "../src/auth/sessions";
import { getDb } from "../src/db/client";
import {
  members,
  projectAccess,
  projects,
  sessions,
  signInMethods,
  teams,
  users,
} from "../src/db/schema";

export const db = () => getDb(env);

/** Everything in makeTeam shares a createdAt, so lists fall back to the id. Two plain ULIDs from the same millisecond sort at random. */
const ulid = monotonicFactory();

type Role = "owner" | "admin" | "lead" | "member" | "guest";

/**
 * A team with an owner (`adminId`), a lead (`memberId`), a member (`internId`) and two projects. The ids keep their
 * pre-1.05 names: step 1.05 turned admins into owners, members into leads and interns into members.
 * Storage is shared within a file, so names are unique. */
export async function makeTeam(teamName = "Team") {
  const now = Date.now();
  const teamId = ulid();
  // Teams in tests are on the Team plan, as every team made before step 5.04 is; plan tests set their own.
  await db()
    .insert(teams)
    .values({ id: teamId, name: teamName, plan: "team", changedAt: now, createdAt: now });

  const addMember = async (
    name: string,
    role: Role,
    status: "invited" | "active" | "revoked" | "ended" = "active",
    endsOn: number | null = null,
    email: string | null = null,
  ) => {
    const id = ulid();
    await db()
      .insert(members)
      .values({ id, teamId, name, email, role, status, endsOn, createdAt: now });
    return id;
  };
  const addProject = async (name: string, parentId: string | null = null) => {
    const id = ulid();
    await db().insert(projects).values({ id, teamId, name, parentId, createdAt: now });
    return id;
  };
  const grant = (memberId: string, projectId: string) =>
    db().insert(projectAccess).values({ teamId, memberId, projectId });
  /** Makes the member the project's owner, so a lead has it as an own branch (step 1.07). */
  const own = (memberId: string, projectId: string) =>
    db().update(projects).set({ ownerMemberId: memberId }).where(eq(projects.id, projectId));

  const adminId = await addMember("Admin", "owner");
  const memberId = await addMember("Member", "lead");
  const internId = await addMember("Intern", "member");
  const projectA = await addProject("Project A");
  const projectB = await addProject("Project B");
  await grant(internId, projectA);

  return {
    teamId,
    adminId,
    memberId,
    internId,
    projectA,
    projectB,
    addMember,
    addProject,
    grant,
    own,
  };
}

export type Options = { method?: string; body?: unknown; headers?: Record<string, string> };

/**
 * A fresh documentation address (2001:db8::/32) for each request, so the per-IP rate limits (step 1.08) only trip in
 * tests that send a fixed `cf-connecting-ip` on purpose. On Cloudflare every request has one.
 */
export const randomIp = () =>
  `2001:db8::${crypto.randomUUID().slice(0, 4)}:${crypto.randomUUID().slice(0, 4)}`;

/** Calls the worker like `exports.default.fetch`, from a fresh address so tests don't share rate-limit counts. */
export const fetchWorker = (input: string | Request, init: RequestInit = {}) =>
  exports.default.fetch(input, {
    ...init,
    headers: { "cf-connecting-ip": randomIp(), ...Object.fromEntries(new Headers(init.headers)) },
  });

export function call(path: string, { method, body, headers }: Options = {}) {
  return exports.default.fetch(`https://tishu.test${path}`, {
    // Sign-in answers with redirects; tests look at them rather than follow them.
    redirect: "manual",
    method: method ?? (body === undefined ? "GET" : "POST"),
    headers: {
      "cf-connecting-ip": randomIp(),
      ...(body !== undefined && { "content-type": "application/json" }),
      ...headers,
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
}

/** The account behind a member, as if they had signed in with Google once. Made on first use. */
export async function userFor(memberId: string) {
  const [member] = await db().select().from(members).where(eq(members.id, memberId));
  if (!member) throw new Error("No such member");
  if (member.userId) return { member, userId: member.userId };
  const userId = ulid();
  await db()
    .insert(users)
    .values({
      id: userId,
      email: member.email ?? `${userId.toLowerCase()}@example.com`,
      name: member.name,
      createdAt: Date.now(),
    });
  await db()
    .insert(signInMethods)
    .values({
      id: ulid(),
      userId,
      provider: "google",
      subject: `sub-${userId}`,
      email: member.email ?? `${userId.toLowerCase()}@example.com`,
      createdAt: Date.now(),
    });
  await db().update(members).set({ userId }).where(eq(members.id, memberId));
  return { member: { ...member, userId }, userId };
}

/** Starts a real session for a member and returns its token. */
export async function signIn(memberId: string) {
  const { member, userId } = await userFor(memberId);
  const session = await newSession(
    { userId, teamId: member.teamId, memberId },
    member.endsOn,
    Date.now(),
  );
  await db().insert(sessions).values(session.row);
  return session;
}

// Promises, so many calls at once for one member share one sign-in.
const tokens = new Map<string, Promise<string>>();

/** Calls the API as a member, using a Bearer token. */
export async function as(memberId: string, path: string, options: Options = {}) {
  let pending = tokens.get(memberId);
  if (!pending) {
    pending = signIn(memberId).then((session) => session.token);
    tokens.set(memberId, pending);
  }
  const token = await pending;
  return call(path, {
    ...options,
    headers: { ...options.headers, authorization: `Bearer ${token}` },
  });
}

/** An error reply as step 1.04 shapes it: the code, a plain-words message and the request id. */
export function errorBody(error: string) {
  return { error, message: expect.any(String), requestId: expect.stringMatching(/^[a-z0-9]{8}$/) };
}

/** Step 5.03: the account a Google sign-in with this `sub` belongs to, as a one-row list like a select. */
export async function userBySub(sub: string) {
  return db()
    .select({ user: users })
    .from(signInMethods)
    .innerJoin(users, eq(users.id, signInMethods.userId))
    .where(and(eq(signInMethods.provider, "google"), eq(signInMethods.subject, sub)))
    .then((rows) => rows.map((row) => row.user));
}
