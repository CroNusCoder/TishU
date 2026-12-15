import { isLiveId, LIVE_KINDS, type LiveEvent, type LiveKind } from "@tishu/shared";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { READ_METHODS } from "../auth/guards";
import { describeError } from "../lib/http";
import { log } from "../lib/log";
import type { AppEnv } from "../types";

/** What the cron and the request runtime use to reach a team's live room. Missing where there is no binding. */
export type LiveRooms = {
  announce: (teamId: string, event: LiveEvent) => Promise<unknown>;
  recheck: (teamId: string) => Promise<unknown>;
};

/** The team's room, named by its id. Every team has its own; nothing else ever reaches it. */
export function liveRooms(env: Env): LiveRooms | undefined {
  const namespace = (env as { TEAM_LIVE?: Env["TEAM_LIVE"] }).TEAM_LIVE;
  if (!namespace) return undefined;
  const room = (teamId: string) => namespace.get(namespace.idFromName(teamId));
  return {
    announce: (teamId, event) => room(teamId).announce(event),
    recheck: (teamId) => room(teamId).recheck(),
  };
}

// Writes that only change things for the person who made them (their own preferences, read marks, devices, sign-out,
// their private drafts from step 3.09, and saved views from step 3.10, which change no one's tasks), so nobody else
// needs to refetch.
const PERSONAL = new Set([
  "me",
  "notifications",
  "devices",
  "logout",
  "auth",
  "connector",
  "live",
  "captures",
  "views",
]);
// Writes that can sign someone out: removing a device, signing out everywhere, revoking, ending or unlinking a member,
// and (step 5.01) switching or leaving a team.
const SIGN_OUTS = new Set(["members", "devices", "logout", "teams"]);
const KINDS: ReadonlySet<string> = new Set(LIVE_KINDS);

/**
 * What a successful write under `/api` means for the team's room: the event to pass on, if any, and whether to check
 * who is still signed in. The event names the API area and the changed thing's id, never anything it says.
 */
export function liveChangeFor(path: string): { event: LiveEvent | null; recheck: boolean } {
  const [, area = "", id] = path.split("/").filter(Boolean);
  const recheck = SIGN_OUTS.has(area);
  if (PERSONAL.has(area)) return { event: null, recheck };
  const kind: LiveKind = KINDS.has(area) ? (area as LiveKind) : "team";
  return { event: { kind, id: isLiveId(id) ? id : null }, recheck };
}

/** Runs after the response where the platform allows it, so nobody waits on the room. */
export function afterResponse(c: Context<AppEnv>, work: Promise<unknown>) {
  const logged = work.catch((error: Error) =>
    log.warn("Couldn't reach the live room", { cause: describeError(error) }),
  );
  try {
    c.executionCtx.waitUntil(logged);
    return Promise.resolve();
  } catch {
    // An in-process call with no execution context (the Claude connector's own requests).
    return logged;
  }
}

/** Step 3.08: after every successful signed-in write, tells the team's room. */
export const announceChanges = createMiddleware<AppEnv>(async (c, next) => {
  await next();
  if (READ_METHODS.includes(c.req.method) || c.res.status >= 400) return;
  const auth = c.get("auth") as AppEnv["Variables"]["auth"] | undefined;
  const rooms = liveRooms(c.env);
  if (!auth || !rooms) return;
  const { event, recheck } = liveChangeFor(c.req.path);
  const teamId = auth.team.id;
  const work = [
    ...(event ? [rooms.announce(teamId, event)] : []),
    ...(recheck ? [rooms.recheck(teamId)] : []),
  ];
  if (work.length > 0) await afterResponse(c, Promise.all(work));
});
