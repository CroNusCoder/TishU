import { type Action, type Actor, can, type Resource, type TeamSettings } from "@tishu/shared";
import { createMiddleware } from "hono/factory";
import { apiError } from "../lib/http";
import type { AppEnv, AuthContext } from "../types";

// Every permission on the server goes through `can()` from packages/shared (fixed decision 3, step 1.07). These are
// the small adapters from a request's auth context to the actor `can()` expects.

/** The team's switches for the member role, as `can()` reads them. */
export const settingsOf = (team: AuthContext["team"]): TeamSettings => ({
  membersCanAssign: team.membersCanAssign,
  membersCanWriteGuides: team.membersCanWriteGuides,
  membersCanEditPrompts: team.membersCanEditPrompts,
});

/** Who is asking, for `can()`. Loads a lead's own branches on first use. */
export async function actorFor(auth: AuthContext): Promise<Actor> {
  return {
    id: auth.member.id,
    role: auth.member.role,
    settings: settingsOf(auth.team),
    ownBranchIds: await auth.ownBranchIds(),
  };
}

/** `can()` for this request. */
export async function allowed(auth: AuthContext, action: Action, resource?: Resource) {
  return can(await actorFor(auth), action, resource);
}

/**
 * Refuses unless `can()` allows it. Use 404 when the person mustn't learn the thing exists (fixed decision 5), and
 * 403 for something they can see but not change.
 */
export async function ensure(
  auth: AuthContext,
  action: Action,
  resource?: Resource,
  status: 403 | 404 = 403,
) {
  if (!(await allowed(auth, action, resource))) {
    throw apiError(status, status === 404 ? "not_found" : "forbidden");
  }
}

/**
 * Middleware for routes that need an action with no resource, such as team settings. Anyone else gets the same 404
 * as a page that isn't there, so the API doesn't tell them which routes exist.
 */
export const requireCan = (action: Action) =>
  createMiddleware<AppEnv>(async (c, next) => {
    await ensure(c.var.auth, action, {}, 404);
    await next();
  });
