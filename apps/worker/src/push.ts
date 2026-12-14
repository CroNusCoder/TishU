import { isPushEndpoint, isQuietHour } from "@tishu/shared";
import { and, eq, inArray, sql } from "drizzle-orm";
import { inIds } from "./auth/access";
import type { Db } from "./db/client";
import { members, pushSubscriptions, teams } from "./db/schema";
import { describeError } from "./lib/http";
import { log } from "./lib/log";

// Web Push with WebCrypto only: aes128gcm (RFC 8188, RFC 8291) and VAPID (RFC 8292). The `web-push` npm package targets Node.

export type PushMessage = { title: string; body: string | null; link: string | null };
export type PushKeys = {
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
};
export type Subscription = { endpoint: string; p256dh: string; auth: string };
export type FetchFn = (
  url: string,
  init: RequestInit,
) => Promise<{ status: number; body?: { cancel: () => Promise<void> } | null }>;

// The free plan allows 50 subrequests per request or cron run.
const MAX_PUSHES = 45;
const RECORD_SIZE = 4096;
const JWT_HOURS = 12;
const REUSE_JWT_MS = (JWT_HOURS - 1) * 60 * 60 * 1000;
// How long a push service may keep trying a phone that's switched off.
const TTL_SECONDS = 24 * 60 * 60;

const text = new TextEncoder();

export function fromBase64Url(value: string) {
  const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export function toBase64Url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function concat(...parts: Uint8Array[]) {
  const joined = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
}

async function hkdf(salt: Uint8Array, secret: Uint8Array, info: Uint8Array, bytes: number) {
  const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt, info },
    key,
    bytes * 8,
  );
  return new Uint8Array(bits);
}

export type ServerKeys = { privateKey: CryptoKey; publicRaw: Uint8Array };

/** One key pair can serve a whole batch, because each message has its own random salt. Generating one per message costs CPU. */
export async function newServerKeys(): Promise<ServerKeys> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const publicRaw = new Uint8Array(
    (await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer,
  );
  return { privateKey: pair.privateKey, publicRaw };
}

/** RFC 8291: encrypts a message so only this subscription can read it. Returns the whole aes128gcm body. */
export async function encryptPayload(
  plaintext: Uint8Array,
  subscription: Pick<Subscription, "p256dh" | "auth">,
  serverKeys: ServerKeys,
  salt: Uint8Array = crypto.getRandomValues(new Uint8Array(16)),
) {
  const uaPublicRaw = fromBase64Url(subscription.p256dh);
  const authSecret = fromBase64Url(subscription.auth);
  const uaPublic = await crypto.subtle.importKey(
    "raw",
    uaPublicRaw,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const shared = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: uaPublic } as unknown as SubtleCryptoDeriveKeyAlgorithm,
      serverKeys.privateKey,
      256,
    ),
  );

  const keyInfo = concat(text.encode("WebPush: info\0"), uaPublicRaw, serverKeys.publicRaw);
  const ikm = await hkdf(authSecret, shared, keyInfo, 32);
  const cek = await hkdf(salt, ikm, text.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, text.encode("Content-Encoding: nonce\0"), 12);

  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  // 0x02 marks the last record, and the only one here.
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce },
      key,
      concat(plaintext, new Uint8Array([2])),
    ),
  );

  const recordSize = new Uint8Array(4);
  new DataView(recordSize.buffer).setUint32(0, RECORD_SIZE);
  const keyIdLength = new Uint8Array([serverKeys.publicRaw.length]);
  return concat(salt, recordSize, keyIdLength, serverKeys.publicRaw, ciphertext);
}

// One signature per push service per 11 hours, kept for as long as this isolate lives.
const jwtCache = new Map<string, { token: string; reuseUntil: number }>();

export const clearJwtCache = () => jwtCache.clear();

/** RFC 8292: proves to the push service that these messages come from whoever holds the VAPID key. */
export async function vapidJwt(
  audience: string,
  keys: Required<PushKeys>,
  now: number,
): Promise<string> {
  const cacheKey = `${keys.VAPID_PUBLIC_KEY}|${audience}`;
  const cached = jwtCache.get(cacheKey);
  if (cached && cached.reuseUntil > now) return cached.token;

  const encodeJson = (value: unknown) => toBase64Url(text.encode(JSON.stringify(value)));
  const unsigned = `${encodeJson({ typ: "JWT", alg: "ES256" })}.${encodeJson({
    aud: audience,
    exp: Math.floor(now / 1000) + JWT_HOURS * 60 * 60,
    sub: keys.VAPID_SUBJECT,
  })}`;

  const publicRaw = fromBase64Url(keys.VAPID_PUBLIC_KEY);
  const privateKey = await crypto.subtle.importKey(
    "jwk",
    {
      kty: "EC",
      crv: "P-256",
      d: keys.VAPID_PRIVATE_KEY,
      x: toBase64Url(publicRaw.slice(1, 33)),
      y: toBase64Url(publicRaw.slice(33, 65)),
    },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, text.encode(unsigned)),
  );

  const token = `${unsigned}.${toBase64Url(signature)}`;
  jwtCache.set(cacheKey, { token, reuseUntil: now + REUSE_JWT_MS });
  return token;
}

const hasAllKeys = (keys: PushKeys): keys is Required<PushKeys> =>
  Boolean(keys.VAPID_PUBLIC_KEY && keys.VAPID_PRIVATE_KEY && keys.VAPID_SUBJECT);

/** Encrypts and sends one message to each subscription. Returns the endpoints that no longer exist. */
export async function pushToSubscriptions(
  subscriptions: Subscription[],
  message: PushMessage,
  keys: Required<PushKeys>,
  now: number,
  fetchFn: FetchFn,
) {
  const plaintext = text.encode(JSON.stringify(message));
  const serverKeys = await newServerKeys();

  const results = await Promise.all(
    subscriptions.map(async (subscription) => {
      try {
        const audience = new URL(subscription.endpoint).origin;
        const [body, jwt] = await Promise.all([
          encryptPayload(plaintext, subscription, serverKeys),
          vapidJwt(audience, keys, now),
        ]);
        const response = await fetchFn(subscription.endpoint, {
          method: "POST",
          headers: {
            authorization: `vapid t=${jwt}, k=${keys.VAPID_PUBLIC_KEY}`,
            "content-encoding": "aes128gcm",
            "content-type": "application/octet-stream",
            ttl: String(TTL_SECONDS),
          },
          body,
        });
        // Unread, it would hold its connection open. Workers allows 6 at once, so a fan-out could stall.
        await response.body?.cancel();
        return response.status === 404 || response.status === 410 ? subscription.endpoint : null;
      } catch (error) {
        // One bad subscription or a push service outage mustn't stop the others.
        log.error("Push failed", { cause: describeError(error as Error) });
        return null;
      }
    }),
  );
  return results.filter((endpoint) => endpoint !== null);
}

/** One batch of pushes, for one team: what a separate invocation needs to send it and tidy up after. */
export type PushBatch = { teamId: string; subscriptions: Subscription[]; message: PushMessage };

/** Hands a batch to another invocation of this Worker, with its own CPU allowance. */
export type SendLater = (batch: PushBatch) => Promise<unknown>;

/**
 * At most this many pushes in one invocation. 15 took about 9 ms of CPU when measured (docs/plans/2.02.md), and the
 * free plan allows 10 ms for the whole request, so a batch stays well under.
 */
export const PUSH_BATCH = 6;

/** Sends one batch and deletes the subscriptions a push service says are gone. */
export async function sendPushBatch(
  db: Db,
  keys: PushKeys,
  { teamId, subscriptions, message }: PushBatch,
  now: number,
  fetchFn: FetchFn = fetch,
) {
  if (!hasAllKeys(keys) || subscriptions.length === 0) return { sent: 0, removed: 0 };
  // Checked again here: this is the one place the Worker fetches a URL it was given.
  const valid = subscriptions.filter((subscription) => isPushEndpoint(subscription.endpoint));
  const gone = await pushToSubscriptions(valid, message, keys, now, fetchFn);
  if (gone.length > 0) {
    await db
      .delete(pushSubscriptions)
      .where(and(eq(pushSubscriptions.teamId, teamId), inArray(pushSubscriptions.endpoint, gone)));
  }
  return { sent: valid.length, removed: gone.length };
}

/**
 * Sends a notification to everyone's devices, except anyone in their quiet hours on the team's clock: their inbox still
 * has it. `notify()` decides the text: it shows on a locked screen, so it never carries people's written words.
 * The first batch goes from here; the rest go to `sendLater`, each in its own invocation, or one after another here
 * where there's no way to hand them on (local dev and tests). With no VAPID key set, this does nothing, so the inbox
 * and bell still work.
 */
export async function sendPushes(
  db: Db,
  keys: PushKeys,
  { teamId, memberIds, message }: { teamId: string; memberIds: string[]; message: PushMessage },
  now: number,
  fetchFn: FetchFn = fetch,
  sendLater?: SendLater,
) {
  if (!hasAllKeys(keys) || memberIds.length === 0) return { sent: 0, removed: 0, handedOn: 0 };

  const rows = await db
    .select({
      endpoint: pushSubscriptions.endpoint,
      p256dh: pushSubscriptions.p256dh,
      auth: pushSubscriptions.auth,
      quietHours: members.quietHours,
      timeZone: teams.timezone,
    })
    .from(pushSubscriptions)
    .innerJoin(members, eq(members.id, pushSubscriptions.memberId))
    .innerJoin(teams, eq(teams.id, pushSubscriptions.teamId))
    .where(
      and(
        eq(pushSubscriptions.teamId, teamId),
        eq(members.teamId, teamId),
        inIds(pushSubscriptions.memberId, memberIds),
        sql`${pushSubscriptions.endpoint} IS NOT NULL`,
      ),
    );

  const subscriptions = rows
    .filter((row) => !isQuietHour(now, row.quietHours, row.timeZone))
    .flatMap(({ endpoint, p256dh, auth }) =>
      endpoint && p256dh && auth && isPushEndpoint(endpoint) ? [{ endpoint, p256dh, auth }] : [],
    )
    .slice(0, MAX_PUSHES);
  if (subscriptions.length === 0) return { sent: 0, removed: 0, handedOn: 0 };

  const batches: Subscription[][] = [];
  for (let i = 0; i < subscriptions.length; i += PUSH_BATCH) {
    batches.push(subscriptions.slice(i, i + PUSH_BATCH));
  }
  const [first = [], ...rest] = batches;

  const here = await sendPushBatch(
    db,
    keys,
    { teamId, subscriptions: first, message },
    now,
    fetchFn,
  );
  const results: { sent: number; removed: number }[] = [];
  let handedOn = 0;
  if (sendLater) {
    // Each batch runs in its own invocation, so none of them adds to this one's CPU time.
    await Promise.all(
      rest.map(async (batch) => {
        try {
          await sendLater({ teamId, subscriptions: batch, message });
          handedOn += batch.length;
        } catch (error) {
          log.error("Couldn't hand on a push batch", { cause: describeError(error as Error) });
        }
      }),
    );
  } else {
    for (const batch of rest) {
      results.push(
        await sendPushBatch(db, keys, { teamId, subscriptions: batch, message }, now, fetchFn),
      );
    }
  }
  return {
    sent: here.sent + handedOn + results.reduce((sum, r) => sum + r.sent, 0),
    removed: here.removed + results.reduce((sum, r) => sum + r.removed, 0),
    handedOn,
  };
}
