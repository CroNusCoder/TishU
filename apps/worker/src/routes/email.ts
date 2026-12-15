import {
  type DigestKind,
  emailWebhookEventSchema,
  type UnsubscribeInfoResponse,
  type UnsubscribeResponse,
  unsubscribeTokenSchema,
} from "@tishu/shared";
import { and, eq, isNotNull } from "drizzle-orm";
import { Hono } from "hono";
import { type Db, getDb } from "../db/client";
import { emailLog, emailSuppressions, members } from "../db/schema";
import type { EmailEnv } from "../email/config";
import { addressHash } from "../email/send";
import { verifyWebhook } from "../email/webhook";
import { sha256Hex } from "../lib/crypto";
import { apiError } from "../lib/http";
import { log } from "../lib/log";
import type { AppEnv } from "../types";

// Step 5.02: the two email endpoints nobody signs in for. The unsubscribe token is the proof for one; the webhook
// signature for the other. Both are public (rate limited by IP) and skip the origin and JSON checks, because mail apps
// and the email service call them, not the TishU page.

export const isEmailPublic = (path: string) =>
  path === "/api/email/webhook" || path.startsWith("/api/email/unsubscribe/");

export const email = new Hono<AppEnv>();

/** The member and kind an unsubscribe token belongs to, or 404. */
async function findUnsubscribe(db: Db, rawToken: string) {
  const token = unsubscribeTokenSchema.safeParse(rawToken);
  if (!token.success) throw apiError(404, "not_found");
  const [row] = await db
    .select({
      kind: emailLog.kind,
      memberId: members.id,
      teamId: members.teamId,
      emailSummary: members.emailSummary,
      emailReview: members.emailReview,
    })
    .from(emailLog)
    .innerJoin(members, eq(members.id, emailLog.memberId))
    .where(and(eq(emailLog.unsubHash, await sha256Hex(token.data)), isNotNull(emailLog.memberId)));
  if (!row || row.kind === "invite") throw apiError(404, "not_found");
  return { ...row, kind: row.kind as DigestKind };
}

email.get("/unsubscribe/:token", async (c) => {
  const row = await findUnsubscribe(getDb(c.env), c.req.param("token"));
  const on = row.kind === "summary" ? row.emailSummary : row.emailReview;
  return c.json<UnsubscribeInfoResponse>({ kind: row.kind, off: !on });
});

// Mail apps POST here with `List-Unsubscribe=One-Click` (RFC 8058); the page posts here too. The body isn't read.
email.post("/unsubscribe/:token", async (c) => {
  const db = getDb(c.env);
  const row = await findUnsubscribe(db, c.req.param("token"));
  await db
    .update(members)
    .set(row.kind === "summary" ? { emailSummary: false } : { emailReview: false })
    .where(and(eq(members.id, row.memberId), eq(members.teamId, row.teamId)));
  log.info("Email unsubscribed", { kind: row.kind });
  return c.json<UnsubscribeResponse>({ ok: true, kind: row.kind });
});

email.post("/webhook", async (c) => {
  const body = await c.req.text();
  const now = Date.now();
  const env: EmailEnv = c.env;
  const signed = await verifyWebhook(
    env.EMAIL_WEBHOOK_SECRET,
    {
      id: c.req.header("svix-id"),
      timestamp: c.req.header("svix-timestamp"),
      signature: c.req.header("svix-signature"),
    },
    body,
    now,
  );
  if (!signed) throw apiError(401, "bad_signature");

  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    throw apiError(400, "bad_json");
  }
  const event = emailWebhookEventSchema.safeParse(json);
  // Deliveries, opens and anything else are acknowledged and ignored, so the service doesn't keep retrying them.
  if (!event.success) return c.json({ ok: true });

  const db = getDb(c.env);
  const { type, data } = event.data;
  const permanent = type === "email.complained" || data.bounce?.type.toLowerCase() === "permanent";
  const status = type === "email.complained" ? "complained" : "bounced";
  if (!permanent) {
    log.info("Email bounced for now", { type: data.bounce?.type ?? null });
    return c.json({ ok: true });
  }
  const hashes = await Promise.all(data.to.map((address) => addressHash(address)));
  await db.batch([
    db.update(emailLog).set({ status }).where(eq(emailLog.providerId, data.email_id)),
    ...hashes.map((toHash) =>
      db
        .insert(emailSuppressions)
        .values({ toHash, reason: status, createdAt: now })
        .onConflictDoNothing(),
    ),
  ]);
  log.info("Email address suppressed", { reason: status, count: hashes.length });
  return c.json({ ok: true });
});
