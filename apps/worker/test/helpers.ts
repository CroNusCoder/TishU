import { env, exports } from "cloudflare:workers";
import { ulid } from "ulid";
import { getDb } from "../src/db/client";
import { members, projectAccess, projects, teams } from "../src/db/schema";

export const db = () => getDb(env);

type Role = "admin" | "member" | "intern";

/** A team with an admin, a member, an intern and two projects. Storage is shared within a file, so names are unique. */
export async function makeTeam(teamName = "Team") {
  const now = Date.now();
  const teamId = ulid();
  const teamCode = `${teamName.toUpperCase()}-${ulid().slice(-8)}`;
  await db()
    .insert(teams)
    .values({ id: teamId, name: teamName, teamCode, changedAt: now, createdAt: now });

  const addMember = async (name: string, role: Role, status: "invited" | "active" = "active") => {
    const id = ulid();
    await db().insert(members).values({ id, teamId, name, role, status, createdAt: now });
    return id;
  };
  const addProject = async (name: string, parentId: string | null = null) => {
    const id = ulid();
    await db().insert(projects).values({ id, teamId, name, parentId, createdAt: now });
    return id;
  };

  const adminId = await addMember("Admin", "admin");
  const memberId = await addMember("Member", "member");
  const internId = await addMember("Intern", "intern");
  const projectA = await addProject("Project A");
  const projectB = await addProject("Project B");
  await db().insert(projectAccess).values({ teamId, memberId: internId, projectId: projectA });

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
