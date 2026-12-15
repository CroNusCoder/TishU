import { can, DEFAULT_TEAM_SETTINGS, type Role } from "@tishu/shared";
import { and, eq, isNotNull } from "drizzle-orm";
import type { Db } from "../db/client";
import { members } from "../db/schema";
import { reviewEmail } from "./messages";
import { type Mailer, sendEmail } from "./send";

/** Never more in one go than a team this size; a bigger team's rest is skipped, not queued. */
const MAX_REVIEW_EMAILS = 50;

/**
 * Step 5.02: the weekly review email, to the active people who turned review emails on. A draft goes to the people who
 * publish it, so they can check it; the published review goes to everyone else who may read it, since the publishers
 * have already seen it. Returns how many emails were tried.
 */
export async function emailReview(
  db: Db,
  mailer: Mailer,
  team: { id: string; name: string },
  reviewId: string,
  stage: "draft" | "published",
  now: number,
) {
  const people = await db
    .select({ id: members.id, role: members.role, email: members.email })
    .from(members)
    .where(
      and(
        eq(members.teamId, team.id),
        eq(members.status, "active"),
        eq(members.emailReview, true),
        isNotNull(members.email),
      ),
    )
    .limit(MAX_REVIEW_EMAILS);
  // Who may publish and who may read come from the permission table: team switches don't change either.
  const actor = (id: string, role: Role) => ({
    id,
    role,
    settings: DEFAULT_TEAM_SETTINGS,
    ownBranchIds: [],
  });
  const to = people.filter((person) => {
    const who = actor(person.id, person.role);
    const manages = can(who, "manage_weekly_review");
    return stage === "draft" ? manages : !manages && can(who, "see_weekly_review");
  });
  for (const person of to) {
    if (!person.email) continue;
    await sendEmail(
      db,
      mailer.config,
      mailer.sender,
      {
        teamId: team.id,
        memberId: person.id,
        to: person.email,
        kind: "weekly_review",
        message: reviewEmail({
          teamName: team.name,
          appOrigin: mailer.config.appOrigin,
          reviewId,
          draft: stage === "draft",
        }),
      },
      now,
    );
  }
  return to.length;
}
