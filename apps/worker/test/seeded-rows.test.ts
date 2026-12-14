import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { members } from "../src/db/schema";
import { buildSeed, SEED_OWNER_EMAIL } from "../src/db/seed";
import { db } from "./helpers";
import { measure } from "./meter";

// Step 1.16's numbers, on the seeded sample team (`pnpm db:seed`): one poll, one Home load and one map load.
// The poll and Home are also measured on a busier team in rows-read.test.ts.

async function seededTeam() {
  await env.DB.batch(buildSeed(Date.now()).map((statement) => env.DB.prepare(statement)));
  const everyone = await db().select().from(members);
  const owner = everyone.find((member) => member.email === SEED_OWNER_EMAIL);
  const asha = everyone.find((member) => member.name === "Asha Rao");
  if (!owner || !asha) throw new Error("The seed has changed");
  // The seeded owner is invited until their first sign-in.
  await db()
    .update(members)
    .set({ status: "active" })
    .where(and(eq(members.id, owner.id), eq(members.teamId, owner.teamId)));
  return { owner: owner.id, intern: asha.id };
}

// What the laptop map asks for: who's signed in, the tree, the team's tasks and today's check-ins.
const MAP = ["/api/me", "/api/projects/tree", "/api/tasks?scope=everyone", "/api/checkins/today"];
const HOME = ["/api/me", "/api/home", "/api/notifications/unread", "/api/checkins/today"];

describe("D1 rows read on the seeded team", () => {
  it("one poll reads one row, the team's, inside the session check", async () => {
    const { intern } = await seededTeam();
    const poll = await measure(intern, ["/api/changes?since=1"]);
    console.log("ROWS seeded poll", JSON.stringify(poll));
    expect(poll.statements).toBe(1);
    // The session check reads the session, the member and the team in one statement, through their keys.
    expect(poll.rows).toBeLessThanOrEqual(3);
  });

  it("a Home load stays under 100 rows and a map load under 300", async () => {
    const { owner, intern } = await seededTeam();
    for (const [who, id] of [
      ["owner", owner],
      ["intern", intern],
    ] as const) {
      const home = await measure(id, HOME);
      const map = await measure(id, MAP);
      console.log(`ROWS seeded home ${who}`, JSON.stringify(home));
      console.log(`ROWS seeded map ${who}`, JSON.stringify(map));
      expect(home.rows, who).toBeLessThan(100);
      expect(map.rows, who).toBeLessThan(300);
    }
  });
});
