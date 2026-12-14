import { zonedDay, addDays } from "@tishu/shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { auditLog, members } from "../src/db/schema";
import { MAX_UPCOMING_AWAY } from "../src/routes/availability";
import { as, db, errorBody, makeTeam } from "./helpers";

type Team = Awaited<ReturnType<typeof makeTeam>>;

const today = () => zonedDay(Date.now(), "Asia/Kolkata");

const setAway = (who: string, body: Record<string, unknown>) =>
  as(who, "/api/availability", { body: { reason: "exams", ...body } });

async function addAway(team: Team, who: string, memberId: string, fromDay: string, toDay: string) {
  const res = await setAway(who, { memberId, fromDay, toDay });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

type Listed = { away: { id: string; memberId: string; memberName: string; canRemove: boolean }[] };
async function list(who: string, from = addDays(today(), -10), to = addDays(today(), 40)) {
  const res = await as(who, `/api/availability?from=${from}&to=${to}`);
  expect(res.status).toBe(200);
  return ((await res.json()) as Listed).away;
}

describe("away days (step 2.08)", () => {
  it("a member sets their own; the team sees it; only they and admins may remove it", async () => {
    const team = await makeTeam();
    const id = await addAway(team, team.internId, team.internId, today(), addDays(today(), 1));

    const seenByThem = await list(team.internId);
    expect(seenByThem).toEqual([
      expect.objectContaining({
        id,
        memberId: team.internId,
        memberName: "Intern",
        canRemove: true,
      }),
    ]);
    expect(await list(team.memberId)).toEqual([expect.objectContaining({ id, canRemove: false })]);
    expect(await list(team.adminId)).toEqual([expect.objectContaining({ id, canRemove: true })]);

    const byLead = await as(team.memberId, `/api/availability/${id}`, { method: "DELETE" });
    expect(byLead.status).toBe(403);
    const byThem = await as(team.internId, `/api/availability/${id}`, { method: "DELETE" });
    expect(byThem.status).toBe(200);
    expect(await list(team.internId)).toEqual([]);
  });

  it("owners and admins set and remove anyone's; leads and members can't set someone else's", async () => {
    const team = await makeTeam();
    const admin = await team.addMember("Admin two", "admin");
    const id = await addAway(team, admin, team.internId, today(), today());
    expect((await as(admin, `/api/availability/${id}`, { method: "DELETE" })).status).toBe(200);

    const byLead = await setAway(team.memberId, {
      memberId: team.internId,
      fromDay: today(),
      toDay: today(),
    });
    expect(byLead.status).toBe(403);
    const byMember = await setAway(team.internId, {
      memberId: team.memberId,
      fromDay: today(),
      toDay: today(),
    });
    expect(byMember.status).toBe(403);
  });

  it("records who did what in the audit log, with the label but nothing typed", async () => {
    const team = await makeTeam();
    await addAway(team, team.internId, team.internId, today(), today());
    const rows = await db().select().from(auditLog).where(eq(auditLog.teamId, team.teamId));
    expect(rows.find((row) => row.action === "away.added")).toMatchObject({
      actorId: team.internId,
      targetId: team.internId,
      detail: { from: today(), to: today(), reason: "exams" },
    });
  });

  it("takes only a label and two real days in order, up to the limits", async () => {
    const team = await makeTeam();
    const base = { memberId: team.internId, fromDay: today(), toDay: today() };
    for (const bad of [
      { ...base, toDay: addDays(today(), -1) },
      { ...base, fromDay: "2026-02-30" },
      { ...base, toDay: addDays(today(), 200) },
      { ...base, reason: "doctor's appointment" },
      { ...base, note: "anything" },
    ]) {
      const res = await setAway(team.internId, bad);
      expect(res.status, JSON.stringify(bad)).toBe(400);
    }
    const wide = await as(
      team.internId,
      `/api/availability?from=${today()}&to=${addDays(today(), 90)}`,
    );
    expect(wide.status).toBe(400);
  });

  it("stops at a limit of upcoming entries per person", async () => {
    const team = await makeTeam();
    for (let i = 0; i < MAX_UPCOMING_AWAY; i += 1) {
      const day = addDays(today(), i * 2);
      await addAway(team, team.internId, team.internId, day, day);
    }
    const res = await setAway(team.internId, {
      memberId: team.internId,
      fromDay: addDays(today(), 100),
      toDay: addDays(today(), 100),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject(errorBody("too_many_away"));
  });

  it("guests neither see nor set away days", async () => {
    const team = await makeTeam();
    const guest = await team.addMember("Guest", "guest");
    await team.grant(guest, team.projectA);
    await addAway(team, team.internId, team.internId, today(), today());
    const listed = await as(guest, `/api/availability?from=${today()}&to=${today()}`);
    expect(listed.status).toBe(404);
    const own = await setAway(guest, { memberId: guest, fromDay: today(), toDay: today() });
    expect(own.status).toBe(404);
    const people = await as(guest, `/api/projects/${team.projectA}/people`);
    const body = (await people.json()) as { people: { id: string; away: unknown[] }[] };
    expect(body.people.find((p) => p.id === team.internId)?.away).toEqual([]);
  });

  it("another team's people and rows are not found, and never listed", async () => {
    const team = await makeTeam();
    const other = await makeTeam("Other");
    const theirs = await addAway(other, other.internId, other.internId, today(), today());

    const forThem = await setAway(team.adminId, {
      memberId: other.internId,
      fromDay: today(),
      toDay: today(),
    });
    expect(forThem.status).toBe(404);
    const remove = await as(team.adminId, `/api/availability/${theirs}`, { method: "DELETE" });
    expect(remove.status).toBe(404);
    expect(await list(team.adminId)).toEqual([]);
    const crafted = await as(
      team.adminId,
      `/api/availability?from=${today()}&to=${today()}&memberId=${other.internId}`,
    );
    expect(((await crafted.json()) as Listed).away).toEqual([]);
  });

  it("people who have left drop out of the list", async () => {
    const team = await makeTeam();
    await addAway(team, team.internId, team.internId, today(), today());
    await db().update(members).set({ status: "ended" }).where(eq(members.id, team.internId));
    expect(await list(team.adminId)).toEqual([]);
  });

  it("lists only what overlaps the window, filtered to one person if asked", async () => {
    const team = await makeTeam();
    await addAway(team, team.internId, team.internId, addDays(today(), 3), addDays(today(), 6));
    await addAway(team, team.adminId, team.memberId, addDays(today(), 20), addDays(today(), 21));
    const window = await list(team.adminId, addDays(today(), 6), addDays(today(), 10));
    expect(window.map((row) => row.memberId)).toEqual([team.internId]);
    const res = await as(
      team.adminId,
      `/api/availability?from=${today()}&to=${addDays(today(), 30)}&memberId=${team.memberId}`,
    );
    expect(((await res.json()) as Listed).away.map((row) => row.memberId)).toEqual([team.memberId]);
  });

  it("the task form's people list carries each person's away days from today on", async () => {
    const team = await makeTeam();
    await addAway(team, team.internId, team.internId, addDays(today(), -5), addDays(today(), -1));
    await addAway(team, team.internId, team.internId, today(), addDays(today(), 2));
    await addAway(team, team.internId, team.internId, addDays(today(), 9), addDays(today(), 9));
    const res = await as(team.adminId, `/api/projects/${team.projectA}/people`);
    const body = (await res.json()) as {
      people: { id: string; away: { fromDay: string; toDay: string }[] }[];
    };
    expect(body.people.find((p) => p.id === team.internId)?.away).toEqual([
      { fromDay: today(), toDay: addDays(today(), 2) },
      { fromDay: addDays(today(), 9), toDay: addDays(today(), 9) },
    ]);
    expect(body.people.find((p) => p.id === team.adminId)?.away).toEqual([]);
  });
});
