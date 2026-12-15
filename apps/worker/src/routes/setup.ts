import {
  type CreateTeamResponse,
  createTeamRequestSchema,
  type SetupStateResponse,
} from "@tishu/shared";
import { Hono } from "hono";
import { clearSetupCookie, endSetupGrant, readSetupGrant } from "../auth/setup-grant";
import { setSessionCookie } from "../auth/sessions";
import { getDb } from "../db/client";
import { deviceLabel } from "../lib/device-label";
import { apiError, parseJson } from "../lib/http";
import { log } from "../lib/log";
import { clientIp } from "../lib/rate-limit";
import { createTeam, creationBlock } from "../lib/teams";
import type { AppEnv } from "../types";

/**
 * Step 5.01: `/api/setup`, for someone who signed in with Google but is in no team. It needs the setup grant the
 * sign-in gave them (auth/setup-grant.ts), never a session, and it can only create a team: no team's data is here.
 */
export const setup = new Hono<AppEnv>();

setup.get("/", async (c) => {
  const db = getDb(c.env);
  const user = await readSetupGrant(c, db, Date.now());
  if (!user) throw apiError(401, "unauthorized");
  const blocked = await creationBlock(db, c.env, user);
  return c.json<SetupStateResponse>({
    email: user.email,
    name: user.name,
    canCreate: blocked === null,
    blocked,
  });
});

setup.post("/team", async (c) => {
  const db = getDb(c.env);
  const now = Date.now();
  const user = await readSetupGrant(c, db, now);
  if (!user) throw apiError(401, "unauthorized");
  const body = await parseJson(c, createTeamRequestSchema);
  const blocked = await creationBlock(db, c.env, user);
  if (blocked) throw apiError(403, blocked);
  const created = await createTeam(
    db,
    {
      user,
      team: body,
      ip: clientIp(c),
      newSessionFor: {
        deviceName: deviceLabel(c.req.header("user-agent")),
        signInMethodId: user.signInMethodId,
      },
    },
    now,
  );
  if (!created.session) throw new Error("Setup made a team without a session");
  // The grant has done its job: from here on they have a session like everyone else.
  await endSetupGrant(db, user.grantId);
  clearSetupCookie(c);
  setSessionCookie(c, created.session.token, created.session.expiresAt, now);
  log.info("team created", { via: "setup" });
  return c.json<CreateTeamResponse>({ ok: true, teamId: created.teamId }, 201);
});
