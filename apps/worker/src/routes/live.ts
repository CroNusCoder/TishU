import { Hono } from "hono";
import { originAllowed } from "../auth/guards";
import { apiError } from "../lib/http";
import { LIVE_HEADERS } from "../live/team-live";
import type { AppEnv } from "../types";

export const live = new Hono<AppEnv>();

/**
 * `GET /api/live`: the WebSocket to the team's room (step 3.08). The session check has already run, so only a signed-in
 * member gets here, and only into their own team's room. Browsers send `Origin` on every handshake, so another site
 * can't open one with a member's cookie.
 */
live.get("/", async (c) => {
  if (c.req.header("upgrade")?.toLowerCase() !== "websocket")
    throw apiError(426, "upgrade_required");
  if (!originAllowed(c)) throw apiError(403, "bad_origin");
  const { member, sessionId, team, via } = c.var.auth;
  const namespace = (c.env as { TEAM_LIVE?: Env["TEAM_LIVE"] }).TEAM_LIVE;
  // The Claude connector never holds a socket open; it reads what it needs when asked.
  if (via !== null || !namespace) throw apiError(404, "not_found");

  // Only the handshake headers and who this is go to the room: never the cookie or the token.
  const headers = new Headers({
    upgrade: "websocket",
    [LIVE_HEADERS.team]: team.id,
    [LIVE_HEADERS.member]: member.id,
    [LIVE_HEADERS.session]: sessionId,
  });
  if (member.endsOn !== null) headers.set(LIVE_HEADERS.endsOn, String(member.endsOn));
  const answer = await namespace
    .get(namespace.idFromName(team.id))
    .fetch("https://live.internal/", { headers });
  if (answer.status !== 101 || !answer.webSocket) throw apiError(503, "live_unavailable");
  // A fresh response, so the API's own headers can be added to it on the way out.
  return new Response(null, { status: 101, webSocket: answer.webSocket });
});
