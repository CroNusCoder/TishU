import { EMAIL_CODE_LENGTH, EMAIL_CODE_MAX_ATTEMPTS, EMAIL_CODE_TTL_MS } from "@tishu/shared";
import { and, desc, eq, gt, isNull, lt, sql } from "drizzle-orm";
import { ulid } from "ulid";
import type { Db } from "../db/client";
import { emailCodes } from "../db/schema";
import { signInCodeMessage } from "../email/messages";
import { addressHash, type Mailer, sendEmail } from "../email/send";
import { sha256Hex } from "../lib/crypto";
import { takeAttempt, type ThrottleRule } from "./throttle";

/**
 * Step 5.03: signing in with a six-digit code sent by email. The code proves the address, nothing more: it signs in to
 * the account that address belongs to, or starts one, through the same `signInWithIdentity` as Google and Microsoft.
 *
 * - Only a hash of each code is kept, salted with the code's own id. A new code replaces the last unused one.
 * - A code works once, for 10 minutes, and dies after 5 wrong tries, counted in one statement so parallel guesses
 *   can't slip past the count.
 * - Asking for codes and trying them are each limited per address and per network address, so guessing someone's
 *   code takes far longer than its life: at most 10 codes a day, and 10 tries an hour, for any one address.
 * - Asking for a code answers the same whether or not the address is known, so it can't be used to find accounts.
 */

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export const startRules = (emailHash: string, ip: string): ThrottleRule[] => [
  { key: `code:send:email:${emailHash}`, limit: 3, windowMs: 15 * MINUTE_MS },
  { key: `code:send:email-day:${emailHash}`, limit: 10, windowMs: DAY_MS },
  { key: `code:send:ip:${ip}`, limit: 10, windowMs: HOUR_MS },
];

export const verifyRules = (emailHash: string, ip: string): ThrottleRule[] => [
  { key: `code:try:email:${emailHash}`, limit: 10, windowMs: HOUR_MS },
  { key: `code:try:ip:${ip}`, limit: 30, windowMs: 15 * MINUTE_MS },
];

/** Every rule is counted, so a refused request still uses up its turn on each. */
async function takeAll(db: Db, rules: ThrottleRule[], now: number) {
  const allowed = await Promise.all(rules.map((rule) => takeAttempt(db, rule, now)));
  return allowed.every(Boolean);
}

/** Six digits, uniformly: values past the last whole million are drawn again rather than folded in. */
export function newCode() {
  const range = 10 ** EMAIL_CODE_LENGTH;
  const limit = Math.floor(0x1_0000_0000 / range) * range;
  const buffer = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buffer);
    const value = buffer[0] ?? limit;
    if (value < limit) return String(value % range).padStart(EMAIL_CODE_LENGTH, "0");
  }
}

const codeHash = (id: string, code: string) => sha256Hex(`${id}:${code}`);

/** Equal-length strings compared without stopping at the first difference. */
function sameText(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export type StartResult = "sent" | "limited";

export async function startEmailCode(
  db: Db,
  mailer: Mailer,
  email: string,
  ip: string,
  now: number,
): Promise<StartResult> {
  const emailHash = await addressHash(email);
  if (!(await takeAll(db, startRules(emailHash, ip), now))) return "limited";

  const id = ulid(now);
  const code = newCode();
  await db.batch([
    // Only the newest code works.
    db
      .update(emailCodes)
      .set({ usedAt: now })
      .where(and(eq(emailCodes.emailHash, emailHash), isNull(emailCodes.usedAt))),
    db.insert(emailCodes).values({
      id,
      emailHash,
      codeHash: await codeHash(id, code),
      expiresAt: now + EMAIL_CODE_TTL_MS,
      createdAt: now,
    }),
  ]);
  // Whether the email went or not, the answer is the same: a refused send (a bounced address, the day's limit) says
  // nothing about whether the address has an account. The email log records what happened.
  await sendEmail(
    db,
    mailer.config,
    mailer.sender,
    {
      teamId: null,
      memberId: null,
      to: email,
      kind: "sign_in_code",
      message: signInCodeMessage(code, EMAIL_CODE_TTL_MS / MINUTE_MS),
    },
    now,
  );
  return "sent";
}

export type VerifyResult = "ok" | "wrong" | "limited";

export async function verifyEmailCode(
  db: Db,
  email: string,
  code: string,
  ip: string,
  now: number,
): Promise<VerifyResult> {
  const emailHash = await addressHash(email);
  if (!(await takeAll(db, verifyRules(emailHash, ip), now))) return "limited";

  const [latest] = await db
    .select({ id: emailCodes.id, codeHash: emailCodes.codeHash })
    .from(emailCodes)
    .where(
      and(
        eq(emailCodes.emailHash, emailHash),
        isNull(emailCodes.usedAt),
        gt(emailCodes.expiresAt, now),
      ),
    )
    .orderBy(desc(emailCodes.createdAt), desc(emailCodes.id))
    .limit(1);
  if (!latest) return "wrong";

  // The try is counted before the code is compared, in one statement: no number of parallel guesses gets more than 5.
  const [counted] = await db
    .update(emailCodes)
    .set({ attempts: sql`${emailCodes.attempts} + 1` })
    .where(
      and(
        eq(emailCodes.id, latest.id),
        isNull(emailCodes.usedAt),
        lt(emailCodes.attempts, EMAIL_CODE_MAX_ATTEMPTS),
      ),
    )
    .returning({ attempts: emailCodes.attempts });
  if (!counted) return "wrong";

  if (!sameText(await codeHash(latest.id, code), latest.codeHash)) {
    if (counted.attempts >= EMAIL_CODE_MAX_ATTEMPTS) {
      await db.update(emailCodes).set({ usedAt: now }).where(eq(emailCodes.id, latest.id));
    }
    return "wrong";
  }

  // Single use: only the request that marks it used goes on.
  const [used] = await db
    .update(emailCodes)
    .set({ usedAt: now })
    .where(and(eq(emailCodes.id, latest.id), isNull(emailCodes.usedAt)))
    .returning({ id: emailCodes.id });
  return used ? "ok" : "wrong";
}

/** The daily cron: codes a day past their end are gone. */
export async function clearOldEmailCodes(db: Db, now: number) {
  await db.delete(emailCodes).where(lt(emailCodes.expiresAt, now - DAY_MS));
}
