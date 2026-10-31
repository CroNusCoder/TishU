import { formatMemberCode, MEMBER_CODE_LENGTH, randomCode } from "@tishu/shared";
import { and, eq, gt, isNull } from "drizzle-orm";
import { ulid } from "ulid";
import type { Db } from "../db/client";
import { memberCodes } from "../db/schema";
import { hmacSha256Hex } from "../lib/crypto";

const HOUR_MS = 60 * 60 * 1000;

export const hashMemberCode = (pepper: string, normalizedCode: string) =>
  hmacSha256Hex(pepper, normalizedCode);

/** A new code and the row to store. The plain code exists only in the return value: it is shown once and never saved. */
export async function createMemberCode(
  pepper: string,
  ids: { teamId: string; memberId: string },
  now: number,
  expiresInHours: number,
) {
  const code = randomCode(MEMBER_CODE_LENGTH, (buffer) => crypto.getRandomValues(buffer));
  const expiresAt = now + expiresInHours * HOUR_MS;
  return {
    code: formatMemberCode(code),
    expiresAt,
    row: {
      id: ulid(now),
      teamId: ids.teamId,
      memberId: ids.memberId,
      codeHash: await hashMemberCode(pepper, code),
      expiresAt,
      createdAt: now,
    },
  };
}

/**
 * Uses up a code. One UPDATE does the check and the mark together, so two simultaneous joins can't both succeed.
 * Returns the member id, or `null` if the code is wrong, expired, used, or from another team.
 */
export async function consumeMemberCode(
  db: Db,
  pepper: string,
  teamId: string,
  normalizedCode: string,
  now: number,
) {
  const codeHash = await hashMemberCode(pepper, normalizedCode);
  const [used] = await db
    .update(memberCodes)
    .set({ usedAt: now })
    .where(
      and(
        eq(memberCodes.codeHash, codeHash),
        eq(memberCodes.teamId, teamId),
        isNull(memberCodes.usedAt),
        gt(memberCodes.expiresAt, now),
      ),
    )
    .returning({ memberId: memberCodes.memberId });
  return used?.memberId ?? null;
}
