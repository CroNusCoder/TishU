import {
  type SignInResponse,
  PAIRING_CODE_LENGTH,
  PAIRING_CODE_MINUTES,
  type PairingCodeResponse,
  pairRequestSchema,
  type PushStatusResponse,
  subscribeRequestSchema,
} from "@tishu/shared";
import { and, eq, gt, isNull, or } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { loadAllowedProjectIds } from "../auth/access";
import { newSession, setSessionCookie } from "../auth/sessions";
import {
  clearOldAttempts,
  giveBackAttempts,
  ipRule,
  takeAttempt,
  type ThrottleRule,
} from "../auth/throttle";
import { type Db, getDb } from "../db/client";
import {
  auditLog,
  members,
  pairingCodes,
  projects,
  pushSubscriptions,
  sessions,
  teams,
} from "../db/schema";
import { hmacSha256Hex } from "../lib/crypto";
import { apiError, parseJson } from "../lib/http";
import type { AppEnv } from "../types";

const MINUTE_MS = 60 * 1000;

// Six digits are guessable from enough addresses, so failures from anywhere count towards one shared limit too.
const PAIR_GLOBAL_RULE: ThrottleRule = { key: "pair:all", limit: 50, windowMs: 15 * MINUTE_MS };

const hashPairingCode = (pepper: string, code: string) => hmacSha256Hex(pepper, `pair:${code}`);

/** A 6-digit code with leading zeros, without modulo bias. */
function randomPairingCode() {
  const buffer = new Uint32Array(1);
  const limit = 4_294_000_000; // The largest multiple of 1,000,000 under 2^32.
  let value: number;
  do {
    crypto.getRandomValues(buffer);
    value = buffer[0] ?? limit;
  } while (value >= limit);
  return String(value % 1_000_000).padStart(PAIRING_CODE_LENGTH, "0");
}

async function isCodeInUse(db: Db, codeHash: string, now: number) {
  const [row] = await db
    .select({ id: pairingCodes.id })
    .from(pairingCodes)
    .where(
      and(
        eq(pairingCodes.codeHash, codeHash),
        isNull(pairingCodes.usedAt),
        gt(pairingCodes.expiresAt, now),
      ),
    );
  return row !== undefined;
}

export const devices = new Hono<AppEnv>();

devices.post("/pairing-code", async (c) => {
  const { member, team } = c.var.auth;
  const db = getDb(c.env);
  const now = Date.now();

  // Two people holding the same live code would be a mix-up, so pick one nobody else has.
  let code = randomPairingCode();
  let codeHash = await hashPairingCode(c.env.CODE_PEPPER, code);
  while (await isCodeInUse(db, codeHash, now)) {
    code = randomPairingCode();
    codeHash = await hashPairingCode(c.env.CODE_PEPPER, code);
  }

  const expiresAt = now + PAIRING_CODE_MINUTES * MINUTE_MS;
  await db.batch([
    // Only the newest code works.
    db
      .delete(pairingCodes)
      .where(and(eq(pairingCodes.memberId, member.id), isNull(pairingCodes.usedAt))),
    db.insert(pairingCodes).values({
      id: ulid(now),
      teamId: team.id,
      memberId: member.id,
      codeHash,
      expiresAt,
      createdAt: now,
    }),
  ]);
  return c.json<PairingCodeResponse>({ code, expiresAt }, 201);
});

devices.get("/push", async (c) => {
  const { sessionId, team } = c.var.auth;
  const [row] = await getDb(c.env)
    .select({ id: pushSubscriptions.id })
    .from(pushSubscriptions)
    .where(and(eq(pushSubscriptions.sessionId, sessionId), eq(pushSubscriptions.teamId, team.id)));
  return c.json<PushStatusResponse>({
    // No private key means this environment can't send yet, so don't offer it.
    publicKey: c.env.VAPID_PRIVATE_KEY ? (c.env.VAPID_PUBLIC_KEY ?? null) : null,
    subscribed: row !== undefined,
  });
});

devices.post("/", async (c) => {
  const { member, sessionId, team } = c.var.auth;
  const body = await parseJson(c, subscribeRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  await db.batch([
    // One per browser. A browser handed to someone else stops alerting the first person.
    db
      .delete(pushSubscriptions)
      .where(
        and(
          eq(pushSubscriptions.teamId, team.id),
          or(
            eq(pushSubscriptions.sessionId, sessionId),
            eq(pushSubscriptions.endpoint, body.endpoint),
          ),
        ),
      ),
    db.insert(pushSubscriptions).values({
      id: ulid(now),
      teamId: team.id,
      memberId: member.id,
      sessionId,
      platform: "web",
      endpoint: body.endpoint,
      p256dh: body.keys.p256dh,
      auth: body.keys.auth,
      appVersion: body.appVersion ?? null,
      createdAt: now,
    }),
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, team.id)),
  ]);
  return c.json({ ok: true }, 201);
});

devices.delete("/", async (c) => {
  const { sessionId, team } = c.var.auth;
  const db = getDb(c.env);
  await db.batch([
    db
      .delete(pushSubscriptions)
      .where(
        and(eq(pushSubscriptions.sessionId, sessionId), eq(pushSubscriptions.teamId, team.id)),
      ),
    db.update(teams).set({ changedAt: Date.now() }).where(eq(teams.id, team.id)),
  ]);
  return c.json({ ok: true });
});

export const pair = new Hono<AppEnv>();

pair.post("/", async (c) => {
  const db = getDb(c.env);
  const now = Date.now();
  const ip = ipRule("pair", c.req.header("cf-connecting-ip") ?? "unknown");

  const body = await parseJson(c, pairRequestSchema);

  if (!(await takeAttempt(db, ip, now))) throw apiError(429, "too_many_attempts");
  if (!(await takeAttempt(db, PAIR_GLOBAL_RULE, now))) {
    await giveBackAttempts(db, [ip], now);
    throw apiError(429, "too_many_attempts");
  }

  const [used] = await db
    .update(pairingCodes)
    .set({ usedAt: now })
    .where(
      and(
        eq(pairingCodes.codeHash, await hashPairingCode(c.env.CODE_PEPPER, body.code)),
        isNull(pairingCodes.usedAt),
        gt(pairingCodes.expiresAt, now),
      ),
    )
    .returning({ memberId: pairingCodes.memberId, teamId: pairingCodes.teamId });

  const [row] = used
    ? await db
        .select({ member: members, team: teams })
        .from(members)
        .innerJoin(teams, eq(members.teamId, teams.id))
        .where(and(eq(members.id, used.memberId), eq(members.teamId, used.teamId)))
    : [];

  const ended = row?.member.endsOn != null && row.member.endsOn <= now;
  const userId = row?.member.userId;
  if (!row || row.member.status !== "active" || ended || !userId) {
    await clearOldAttempts(db, now);
    throw apiError(401, "invalid_code");
  }

  await giveBackAttempts(db, [ip, PAIR_GLOBAL_RULE], now);

  const { member, team } = row;
  const session = await newSession(
    { userId, teamId: team.id, memberId: member.id },
    member.endsOn,
    now,
    body.deviceName ?? null,
  );
  await db.batch([
    db.insert(sessions).values(session.row),
    db.insert(auditLog).values({
      id: ulid(now),
      teamId: team.id,
      actorId: member.id,
      action: "device.paired",
      target: member.id,
      at: now,
    }),
  ]);

  setSessionCookie(c, session.token, session.expiresAt, now);
  const allowed = new Set(await loadAllowedProjectIds(db, member, team.id));
  const names = await db
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(eq(projects.teamId, team.id));
  return c.json<SignInResponse>({
    member: { id: member.id, name: member.name, role: member.role, endsOn: member.endsOn },
    team: { name: team.name },
    projects: names.filter((p) => allowed.has(p.id)),
  });
});
