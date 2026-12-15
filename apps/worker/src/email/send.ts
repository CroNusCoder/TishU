import {
  DIGEST_KINDS,
  type DigestKind,
  type EmailKind,
  type EmailStatus,
  normalizeEmail,
} from "@tishu/shared";
import { and, count, eq, gte, lt } from "drizzle-orm";
import { ulid } from "ulid";
import { randomToken } from "../auth/sessions";
import type { Db } from "../db/client";
import { emailLog, emailSuppressions } from "../db/schema";
import { sha256Hex } from "../lib/crypto";
import { log } from "../lib/log";
import { type EmailConfig, type EmailEnv, emailConfig } from "./config";
import { type Message, renderHtml, renderText, unsubscribeBlocks } from "./messages";
import { EmailRefused, type EmailSender, type FetchFn, resendSender } from "./sender";

const DAY_MS = 24 * 60 * 60 * 1000;

/** The hash every email table keys an address by, so no table holds an address in the clear. */
export const addressHash = (address: string) => sha256Hex(normalizeEmail(address));

export interface EmailRequest {
  teamId: string | null;
  memberId: string | null;
  to: string;
  kind: EmailKind;
  message: Message;
}

/** Sends counted today, for the whole app and for one team. Only `sent` rows count. */
async function sentToday(db: Db, teamId: string | null, now: number) {
  const since = now - DAY_MS;
  const [all] = await db
    .select({ n: count() })
    .from(emailLog)
    .where(and(eq(emailLog.status, "sent"), gte(emailLog.createdAt, since)));
  if (teamId === null) return { all: all?.n ?? 0, team: 0 };
  const [team] = await db
    .select({ n: count() })
    .from(emailLog)
    .where(
      and(eq(emailLog.teamId, teamId), eq(emailLog.status, "sent"), gte(emailLog.createdAt, since)),
    );
  return { all: all?.n ?? 0, team: team?.n ?? 0 };
}

/**
 * Sends one email, unless the address has bounced or complained, or a send limit is reached. Every attempt leaves one
 * `email_log` row saying what happened. Never throws for a refused send: an email is never worth failing the request
 * or the cron run it rides on.
 */
export async function sendEmail(
  db: Db,
  config: EmailConfig,
  sender: EmailSender,
  request: EmailRequest,
  now: number,
): Promise<EmailStatus> {
  const toHash = await addressHash(request.to);
  const row = {
    teamId: request.teamId,
    memberId: request.memberId,
    toHash,
    kind: request.kind,
    createdAt: now,
  };
  const record = (
    status: EmailStatus,
    extra: { providerId?: string | null; unsubHash?: string } = {},
  ) => db.insert(emailLog).values({ id: ulid(now), ...row, status, ...extra });

  const [suppressed] = await db
    .select({ reason: emailSuppressions.reason })
    .from(emailSuppressions)
    .where(eq(emailSuppressions.toHash, toHash));
  if (suppressed) {
    await record("suppressed");
    return "suppressed";
  }

  const sent = await sentToday(db, request.teamId, now);
  if (
    sent.all >= config.dailyLimit ||
    (request.teamId !== null && sent.team >= config.teamDailyLimit)
  ) {
    log.warn("Email limit reached", {
      kind: request.kind,
      scope: sent.all >= config.dailyLimit ? "global" : "team",
    });
    await record("limited");
    return "limited";
  }

  let blocks = request.message.blocks;
  const headers: Record<string, string> = {};
  let unsubHash: string | undefined;
  // Only digests carry an unsubscribe link: an invite or a sign-in code is mail the person asked for, once.
  const digest = (DIGEST_KINDS as readonly string[]).includes(request.kind)
    ? (request.kind as DigestKind)
    : null;
  if (digest) {
    const token = randomToken();
    unsubHash = await sha256Hex(token);
    // RFC 8058: mail apps show their own Unsubscribe button and POST to this address in one click.
    headers["List-Unsubscribe"] = `<${config.appOrigin}/api/email/unsubscribe/${token}>`;
    headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
    blocks = [...blocks, ...unsubscribeBlocks(digest, `${config.appOrigin}/unsubscribe/${token}`)];
  }

  try {
    const { id } = await sender.send({
      to: request.to,
      subject: request.message.subject,
      text: renderText(blocks),
      html: renderHtml(blocks),
      headers,
    });
    await record("sent", { providerId: id, ...(unsubHash && { unsubHash }) });
    return "sent";
  } catch (error) {
    log.warn("Email not sent", {
      kind: request.kind,
      status: error instanceof EmailRefused ? error.status : null,
      cause: error instanceof EmailRefused ? null : error instanceof Error ? error.name : "unknown",
    });
    await record("failed");
    return "failed";
  }
}

/** Everything needed to send: the environment's settings and a sender for its service. */
export interface Mailer {
  config: EmailConfig;
  sender: EmailSender;
}

/** Null when email isn't set up in this environment. */
export function mailerFor(env: EmailEnv, fetchFn?: FetchFn): Mailer | null {
  const config = emailConfig(env);
  return config ? { config, sender: resendSender(config, fetchFn) } : null;
}

/** How long the email log is kept. Unsubscribe links in emails older than this stop working. */
export const EMAIL_LOG_KEEP_MS = 365 * DAY_MS;

export async function clearOldEmailLog(db: Db, now: number) {
  await db.delete(emailLog).where(lt(emailLog.createdAt, now - EMAIL_LOG_KEEP_MS));
}
