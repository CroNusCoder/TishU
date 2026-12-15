import { can } from "@tishu/shared";
import { Hono } from "hono";
import { actorFor } from "../auth/permissions";
import { getDb } from "../db/client";
import { riskRadar } from "../lib/risk";
import type { AppEnv, AuthContext } from "../types";

export const risk = new Hono<AppEnv>();

/**
 * Step 4.07: "At risk this week". Owners and admins see the whole team; a lead sees only the branches they lead; for
 * everyone else the list is empty rather than refused, so Home can ask without knowing the role.
 */
risk.get("/", async (c) => {
  const auth = c.var.auth;
  return c.json(await riskRadar(getDb(c.env), auth.team, await riskProjectIds(auth), Date.now()));
});

/** The projects whose tasks this person may see on the radar. */
export async function riskProjectIds(auth: AuthContext) {
  const actor = await actorFor(auth);
  return (await auth.allowedProjectIds()).filter((projectId) =>
    can(actor, "see_risk", { projectId }),
  );
}
