import {
  can,
  type HandoverWork,
  idSchema,
  saveHandoverNoteRequestSchema,
  WRAP_UP_MS,
  type WrapUpResponse,
} from "@tishu/shared";
import { and, asc, eq, gt, inArray, lte, ne } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { actorFor, allowed } from "../auth/permissions";
import { type Db, getDb } from "../db/client";
import { auditLog, members } from "../db/schema";
import { loadBranchLeads } from "../lib/checkins";
import { heldWorkOf, memberProjectIds } from "../lib/handover";
import { apiError, parseJson } from "../lib/http";
import type { AppEnv, AuthContext } from "../types";

// Step 2.12: the Wrap up card, and the handover note.

type Member = typeof members.$inferSelect;

/** A team member who isn't a guest, or 404: guests hold no team work, and other teams' people don't exist here. */
async function findPerson(db: Db, teamId: string, rawId: string) {
  const id = idSchema.safeParse(rawId);
  if (!id.success) throw apiError(404, "not_found");
  const [person] = await db
    .select()
    .from(members)
    .where(and(eq(members.id, id.data), eq(members.teamId, teamId), ne(members.role, "guest")));
  if (!person) throw apiError(404, "not_found");
  return person;
}

const scopeOf = async (db: Db, teamId: string, person: Member) => ({
  memberId: person.id,
  memberProjectIds: await memberProjectIds(db, teamId, person.id),
});

/** Whether any active lead is in charge above one of these projects. */
async function hasBranchLead(
  db: Db,
  teamId: string,
  projectIds: readonly string[],
  except: string,
) {
  for (const projectId of projectIds) {
    const leads = await loadBranchLeads(db, teamId, projectId);
    if (leads.some((id) => id !== except)) return true;
  }
  return false;
}

export const handover = new Hono<AppEnv>();

/**
 * The Wrap up cards this person should see: their own in the last 7 days before their end date, and those of the
 * people they lead. Owners and admins get a card only for someone with no lead above them, so the card reaches
 * whoever looks after that person, once.
 */
handover.get("/wrap-up", async (c) => {
  const auth: AuthContext = c.var.auth;
  const db = getDb(c.env);
  const now = Date.now();
  // Guests hold no team work, so have no handover (`can()`: read_handover).
  if (!(await allowed(auth, "read_handover", { memberId: auth.member.id }))) {
    return c.json<WrapUpResponse>({ cards: [] });
  }
  const leaving = await db
    .select()
    .from(members)
    .where(
      and(
        eq(members.teamId, auth.team.id),
        inArray(members.status, ["invited", "active"]),
        ne(members.role, "guest"),
        gt(members.endsOn, now),
        lte(members.endsOn, now + WRAP_UP_MS),
      ),
    )
    .orderBy(asc(members.endsOn), asc(members.id));
  const actor = await actorFor(auth);
  const cards: WrapUpResponse["cards"] = [];
  for (const person of leaving) {
    const isYou = person.id === auth.member.id;
    if (!isYou) {
      const scope = await scopeOf(db, auth.team.id, person);
      if (!can(actor, "read_handover", scope)) continue;
      const leadsThem = scope.memberProjectIds.some((id) => actor.ownBranchIds.includes(id));
      if (!leadsThem) {
        // Owners and admins: only when nobody else leads them.
        if (await hasBranchLead(db, auth.team.id, scope.memberProjectIds, person.id)) continue;
      }
    }
    const work = await heldWorkOf(
      db,
      auth.team.id,
      person,
      can(actor, "write_handover", { memberId: person.id }),
    );
    cards.push({ ...work, isYou });
  }
  return c.json<WrapUpResponse>({ cards });
});

/** Someone's handover: what they hold and their note. Owners, admins, the leads of their branches, and themselves. */
handover.get("/:memberId", async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const person = await findPerson(db, auth.team.id, c.req.param("memberId"));
  if (!(await allowed(auth, "read_handover", await scopeOf(db, auth.team.id, person)))) {
    throw apiError(404, "not_found");
  }
  const canEdit = await allowed(auth, "write_handover", { memberId: person.id });
  return c.json<HandoverWork>(await heldWorkOf(db, auth.team.id, person, canEdit));
});

/** Writes the note. Theirs to write; owners and admins may fill it in. Others who can read it get 403. */
handover.put("/:memberId/note", async (c) => {
  const auth = c.var.auth;
  const body = await parseJson(c, saveHandoverNoteRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  const person = await findPerson(db, auth.team.id, c.req.param("memberId"));
  if (!(await allowed(auth, "read_handover", await scopeOf(db, auth.team.id, person)))) {
    throw apiError(404, "not_found");
  }
  if (!(await allowed(auth, "write_handover", { memberId: person.id }))) {
    throw apiError(403, "forbidden");
  }
  const md = body.md === "" ? null : body.md;
  await db.batch([
    db
      .update(members)
      .set({ handoverMd: md, handoverUpdatedAt: md === null ? null : now })
      .where(and(eq(members.id, person.id), eq(members.teamId, auth.team.id))),
    db.insert(auditLog).values({
      id: ulid(now),
      teamId: auth.team.id,
      actorId: auth.member.id,
      action: "handover.note_saved",
      target: person.id,
      at: now,
    }),
  ]);
  const [saved] = await db.select().from(members).where(eq(members.id, person.id));
  if (!saved) throw apiError(404, "not_found");
  return c.json<HandoverWork>(await heldWorkOf(db, auth.team.id, saved, true));
});
