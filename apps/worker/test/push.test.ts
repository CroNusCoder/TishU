import { env } from "cloudflare:workers";
import type { PushStatusResponse } from "@tishu/shared";
import { isPushEndpoint, isQuietHour, quietHoursEnd } from "@tishu/shared";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { members, pushSubscriptions, sessions, teams } from "../src/db/schema";
import { notify, pushBatchSender, type Runtime } from "../src/notify";
import {
  clearJwtCache,
  encryptPayload,
  fromBase64Url,
  newServerKeys,
  PUSH_BATCH,
  type PushBatch,
  sendPushBatch,
  sendPushes,
  toBase64Url,
  vapidJwt,
} from "../src/push";
import { as, call, db, makeTeam, signIn } from "./helpers";

const keys = {
  VAPID_PUBLIC_KEY: env.VAPID_PUBLIC_KEY,
  VAPID_PRIVATE_KEY: env.VAPID_PRIVATE_KEY,
  VAPID_SUBJECT: "https://tishu.test",
};

beforeEach(() => clearJwtCache());

// A browser's side of a subscription, so tests can decrypt what's sent to it.
async function fakeBrowser() {
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const publicRaw = new Uint8Array(
    (await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer,
  );
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return { pair, publicRaw, auth, p256dh: toBase64Url(publicRaw), authB64: toBase64Url(auth) };
}

const text = new TextEncoder();

async function hkdf(salt: Uint8Array, secret: Uint8Array, info: Uint8Array, bytes: number) {
  const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(
    await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, bytes * 8),
  );
}

/** RFC 8291 from the receiving end, written separately from the code under test. */
async function decrypt(
  body: Uint8Array,
  browser: { privateKey: CryptoKey; publicRaw: Uint8Array; auth: Uint8Array },
) {
  const salt = body.slice(0, 16);
  const idLength = body[20] ?? 0;
  const serverPublicRaw = body.slice(21, 21 + idLength);
  const ciphertext = body.slice(21 + idLength);
  const serverPublic = await crypto.subtle.importKey(
    "raw",
    serverPublicRaw,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const shared = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: serverPublic } as unknown as SubtleCryptoDeriveKeyAlgorithm,
      browser.privateKey,
      256,
    ),
  );
  const info = new Uint8Array([
    ...text.encode("WebPush: info\0"),
    ...browser.publicRaw,
    ...serverPublicRaw,
  ]);
  const ikm = await hkdf(browser.auth, shared, info, 32);
  const cek = await hkdf(salt, ikm, text.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, text.encode("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
  const plain = new Uint8Array(
    await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, key, ciphertext),
  );
  expect(plain.at(-1)).toBe(2);
  return new TextDecoder().decode(plain.slice(0, -1));
}

describe("encryption", () => {
  // RFC 8291, Appendix A.
  const VECTOR = {
    plaintext: "V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24",
    asPublic:
      "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
    asPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
    uaPublic:
      "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
    salt: "DGv6ra1nlYgDCS1FRnbzlw",
    auth: "BTBZMqHH6r4Tts7J_aSIgg",
    body: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
  };

  it("matches the test vector in RFC 8291", async () => {
    const publicRaw = fromBase64Url(VECTOR.asPublic);
    const privateKey = await crypto.subtle.importKey(
      "jwk",
      {
        kty: "EC",
        crv: "P-256",
        d: VECTOR.asPrivate,
        x: toBase64Url(publicRaw.slice(1, 33)),
        y: toBase64Url(publicRaw.slice(33, 65)),
      },
      { name: "ECDH", namedCurve: "P-256" },
      false,
      ["deriveBits"],
    );
    const body = await encryptPayload(
      fromBase64Url(VECTOR.plaintext),
      { p256dh: VECTOR.uaPublic, auth: VECTOR.auth },
      { privateKey, publicRaw },
      fromBase64Url(VECTOR.salt),
    );
    expect(toBase64Url(body)).toBe(VECTOR.body);
  });

  it("the browser can read what's sent, and two messages never look the same", async () => {
    const browser = await fakeBrowser();
    const subscription = { p256dh: browser.p256dh, auth: browser.authB64 };
    const server = await newServerKeys();
    const first = await encryptPayload(text.encode("Hello"), subscription, server);
    const second = await encryptPayload(text.encode("Hello"), subscription, server);
    expect(toBase64Url(first)).not.toBe(toBase64Url(second));
    const target = {
      privateKey: browser.pair.privateKey,
      publicRaw: browser.publicRaw,
      auth: browser.auth,
    };
    expect(await decrypt(first, target)).toBe("Hello");
    expect(await decrypt(second, target)).toBe("Hello");
  });

  it("someone else's keys can't read it", async () => {
    const browser = await fakeBrowser();
    const stranger = await fakeBrowser();
    const body = await encryptPayload(
      text.encode("Secret"),
      { p256dh: browser.p256dh, auth: browser.authB64 },
      await newServerKeys(),
    );
    await expect(
      decrypt(body, {
        privateKey: stranger.pair.privateKey,
        publicRaw: stranger.publicRaw,
        auth: stranger.auth,
      }),
    ).rejects.toThrow();
  });
});

describe("the VAPID token", () => {
  const AUDIENCE = "https://fcm.googleapis.com";
  const decodePart = (part: string | undefined) =>
    JSON.parse(new TextDecoder().decode(fromBase64Url(part ?? ""))) as Record<string, unknown>;

  it("is a valid ES256 JWT for that push service, signed by our key", async () => {
    const now = Date.UTC(2026, 5, 10);
    const token = await vapidJwt(AUDIENCE, keys, now);
    const [header, claims, signature] = token.split(".");
    expect(decodePart(header)).toEqual({ typ: "JWT", alg: "ES256" });
    expect(decodePart(claims)).toEqual({
      aud: AUDIENCE,
      exp: now / 1000 + 12 * 60 * 60,
      sub: "https://tishu.test",
    });
    const publicKey = await crypto.subtle.importKey(
      "raw",
      fromBase64Url(keys.VAPID_PUBLIC_KEY),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    const valid = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      publicKey,
      fromBase64Url(signature ?? ""),
      text.encode(`${header}.${claims}`),
    );
    expect(valid).toBe(true);
  });

  it("is reused until an hour before it expires, per push service", async () => {
    const now = Date.UTC(2026, 5, 10);
    const first = await vapidJwt(AUDIENCE, keys, now);
    expect(await vapidJwt(AUDIENCE, keys, now + 60_000)).toBe(first);
    expect(await vapidJwt("https://web.push.apple.com", keys, now)).not.toBe(first);
    expect(await vapidJwt(AUDIENCE, keys, now + 11 * 3_600_000)).not.toBe(first);
  });
});

describe("where the Worker will send", () => {
  it.each([
    "https://fcm.googleapis.com/fcm/send/abc",
    "https://updates.push.services.mozilla.com/wpush/v2/abc",
    "https://web.push.apple.com/abc",
    "https://wns2-par02p.notify.windows.com/w/?token=abc",
  ])("accepts %s", (endpoint) => {
    expect(isPushEndpoint(endpoint)).toBe(true);
  });

  it.each([
    "http://fcm.googleapis.com/fcm/send/abc",
    "https://evil.example/fcm",
    "https://fcm.googleapis.com.evil.example/",
    "https://evilfcm.googleapis.com/",
    "https://fcm.googleapis.com:8443/",
    "https://user:pass@fcm.googleapis.com/",
    "https://127.0.0.1/",
    "https://tishu.test/api/members",
    "not a url",
  ])("refuses %s", (endpoint) => {
    expect(isPushEndpoint(endpoint)).toBe(false);
  });
});

describe("quiet hours", () => {
  const INDIA = "Asia/Kolkata";
  const at = (hours: number, minutes = 0) => Date.UTC(2026, 5, 10, hours - 5, minutes - 30);

  it("default to 10 PM to 7 AM on the team's clock, across midnight", () => {
    expect(isQuietHour(at(21, 59), null, INDIA)).toBe(false);
    expect(isQuietHour(at(22, 0), null, INDIA)).toBe(true);
    expect(isQuietHour(at(23, 59), null, INDIA)).toBe(true);
    expect(isQuietHour(at(6, 59), null, INDIA)).toBe(true);
    expect(isQuietHour(at(7, 0), null, INDIA)).toBe(false);
    expect(isQuietHour(at(12, 0), null, INDIA)).toBe(false);
  });

  it("can be set per person, and needn't cross midnight", () => {
    const lunch = { start: "13:00", end: "14:00" };
    expect(isQuietHour(at(13, 30), lunch, INDIA)).toBe(true);
    expect(isQuietHour(at(14, 0), lunch, INDIA)).toBe(false);
    expect(isQuietHour(at(23, 0), lunch, INDIA)).toBe(false);
  });

  it("follow a team in New York, summer time included", () => {
    const NEW_YORK = "America/New_York";
    // 10:30 PM in New York in June (UTC-4) is 8 AM in India: quiet there, not here.
    const lateInNewYork = Date.UTC(2026, 5, 11, 2, 30);
    expect(isQuietHour(lateInNewYork, null, NEW_YORK)).toBe(true);
    expect(isQuietHour(lateInNewYork, null, INDIA)).toBe(false);
    // In January New York is UTC-5: 6:30 AM there is 11:30 UTC.
    expect(isQuietHour(Date.UTC(2026, 0, 15, 11, 30), null, NEW_YORK)).toBe(true);
    expect(isQuietHour(Date.UTC(2026, 0, 15, 12, 0), null, NEW_YORK)).toBe(false);
  });

  it("end at 7 AM on the team's clock, the same night or the next morning", () => {
    const NEW_YORK = "America/New_York";
    // 11 PM on 10 June in New York ends at 7 AM on 11 June, which is 11:00 UTC.
    expect(quietHoursEnd(Date.UTC(2026, 5, 11, 3, 0), null, NEW_YORK)).toBe(
      Date.UTC(2026, 5, 11, 11, 0),
    );
    // 3 AM the same night ends the same morning.
    expect(quietHoursEnd(Date.UTC(2026, 5, 11, 7, 0), null, NEW_YORK)).toBe(
      Date.UTC(2026, 5, 11, 11, 0),
    );
  });
});

async function subscribe(team: { teamId: string }, memberId: string, name = "abc") {
  const session = await signIn(memberId);
  const browser = await fakeBrowser();
  const endpoint = `https://fcm.googleapis.com/fcm/send/${name}-${memberId}`;
  await db()
    .insert(pushSubscriptions)
    .values({
      id: `sub-${name}-${memberId}`,
      teamId: team.teamId,
      memberId,
      sessionId: session.row.id,
      platform: "web",
      endpoint,
      p256dh: browser.p256dh,
      auth: browser.authB64,
      createdAt: Date.now(),
    });
  return { endpoint, browser };
}

// Noon IST, outside the default quiet hours.
const NOON = Date.UTC(2026, 5, 10, 6, 30);

describe("sending", () => {
  const stubFetch = (status = 201) => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchFn = async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return { status };
    };
    return { calls, fetchFn };
  };

  it("sends the right headers and an encrypted body the browser can read", async () => {
    const team = await makeTeam();
    const { endpoint, browser } = await subscribe(team, team.internId);
    const { calls, fetchFn } = stubFetch();
    const message = { title: "Admin", body: 'assigned you "T"', link: "/tasks/1" };

    const result = await sendPushes(
      db(),
      keys,
      { teamId: team.teamId, memberIds: [team.internId], message },
      NOON,
      fetchFn,
    );

    expect(result).toEqual({ sent: 1, removed: 0, handedOn: 0 });
    const [call] = calls;
    expect(call?.url).toBe(endpoint);
    const headers = call?.init.headers as Record<string, string>;
    expect(headers["content-encoding"]).toBe("aes128gcm");
    expect(headers.authorization).toMatch(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=/);
    expect(headers.authorization).toContain(`k=${keys.VAPID_PUBLIC_KEY}`);
    expect(Number(headers.ttl)).toBeGreaterThan(0);
    // What the push service sees is unreadable; what the browser reads is the message.
    const body = call?.init.body as Uint8Array;
    expect(new TextDecoder().decode(body)).not.toContain("assigned you");
    expect(
      JSON.parse(
        await decrypt(body, {
          privateKey: browser.pair.privateKey,
          publicRaw: browser.publicRaw,
          auth: browser.auth,
        }),
      ),
    ).toEqual(message);
  });

  it.each([404, 410])("deletes a subscription that answers %i", async (status) => {
    const team = await makeTeam();
    await subscribe(team, team.internId);
    const { fetchFn } = stubFetch(status);
    const result = await sendPushes(
      db(),
      keys,
      {
        teamId: team.teamId,
        memberIds: [team.internId],
        message: { title: "T", body: null, link: null },
      },
      NOON,
      fetchFn,
    );
    expect(result).toEqual({ sent: 1, removed: 1, handedOn: 0 });
    const rows = await db()
      .select()
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.memberId, team.internId));
    expect(rows).toEqual([]);
  });

  it.each([201, 429, 500])("keeps a subscription that answers %i", async (status) => {
    const team = await makeTeam();
    await subscribe(team, team.internId);
    const { fetchFn } = stubFetch(status);
    await sendPushes(
      db(),
      keys,
      {
        teamId: team.teamId,
        memberIds: [team.internId],
        message: { title: "T", body: null, link: null },
      },
      NOON,
      fetchFn,
    );
    const rows = await db()
      .select()
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.memberId, team.internId));
    expect(rows).toHaveLength(1);
  });

  it("one push service failing doesn't stop the others", async () => {
    const team = await makeTeam();
    await subscribe(team, team.internId);
    await subscribe(team, team.adminId);
    let count = 0;
    const result = await sendPushes(
      db(),
      keys,
      {
        teamId: team.teamId,
        memberIds: [team.internId, team.adminId],
        message: { title: "T", body: null, link: null },
      },
      NOON,
      async () => {
        count += 1;
        if (count === 1) throw new Error("Network down");
        return { status: 201 };
      },
    );
    expect(count).toBe(2);
    expect(result.sent).toBe(2);
  });

  it("doesn't push during quiet hours, and honours each person's own", async () => {
    const team = await makeTeam();
    await subscribe(team, team.internId);
    await subscribe(team, team.adminId);
    await db()
      .update(members)
      .set({ quietHours: { start: "12:00", end: "13:00" } })
      .where(eq(members.id, team.adminId));

    const send = async (now: number) => {
      const { calls, fetchFn } = stubFetch();
      await sendPushes(
        db(),
        keys,
        {
          teamId: team.teamId,
          memberIds: [team.internId, team.adminId],
          message: { title: "T", body: null, link: null },
        },
        now,
        fetchFn,
      );
      return calls.map((c) => c.url);
    };

    // Noon: only the admin is quiet. 11 PM: only the intern, on the default hours, is.
    const noon = await send(NOON);
    expect(noon).toHaveLength(1);
    expect(noon[0]).toContain(team.internId);
    const night = await send(Date.UTC(2026, 5, 10, 17, 30));
    expect(night).toHaveLength(1);
    expect(night[0]).toContain(team.adminId);
  });

  it("with no VAPID key, sends nothing and doesn't fail", async () => {
    const team = await makeTeam();
    await subscribe(team, team.internId);
    const { calls, fetchFn } = stubFetch();
    const result = await sendPushes(
      db(),
      {},
      {
        teamId: team.teamId,
        memberIds: [team.internId],
        message: { title: "T", body: null, link: null },
      },
      NOON,
      fetchFn,
    );
    expect(result).toEqual({ sent: 0, removed: 0, handedOn: 0 });
    expect(calls).toEqual([]);
  });

  it("never sends to another team's subscription, or to a bad endpoint in the database", async () => {
    const team = await makeTeam();
    const other = await makeTeam();
    await subscribe(other, other.internId);
    await subscribe(team, team.internId);
    await db()
      .update(pushSubscriptions)
      .set({ endpoint: "https://evil.example/steal" })
      .where(eq(pushSubscriptions.memberId, team.internId));
    const { calls, fetchFn } = stubFetch();
    await sendPushes(
      db(),
      keys,
      {
        teamId: team.teamId,
        memberIds: [team.internId, other.internId],
        message: { title: "T", body: null, link: null },
      },
      NOON,
      fetchFn,
    );
    expect(calls).toEqual([]);
  });

  it("reads quiet hours on the team's own clock", async () => {
    const team = await makeTeam();
    await subscribe(team, team.internId);
    await db().update(teams).set({ timezone: "America/New_York" }).where(eq(teams.id, team.teamId));
    const { calls, fetchFn } = stubFetch();
    const message = { title: "T", body: null, link: null };
    // Noon in India is 2:30 AM in New York: quiet there.
    await sendPushes(
      db(),
      keys,
      { teamId: team.teamId, memberIds: [team.internId], message },
      NOON,
      fetchFn,
    );
    expect(calls).toHaveLength(0);
    // 10:30 PM in India is 1 PM in New York.
    await sendPushes(
      db(),
      keys,
      { teamId: team.teamId, memberIds: [team.internId], message },
      Date.UTC(2026, 5, 10, 17, 0),
      fetchFn,
    );
    expect(calls).toHaveLength(1);
  });

  describe("in batches, so no one invocation encrypts too many (step 2.02)", () => {
    async function teamWithDevices(count: number) {
      const team = await makeTeam();
      for (let i = 0; i < count; i += 1) await subscribe(team, team.internId, `d${i}`);
      return team;
    }
    const message = { title: "Admin", body: "assigned you", link: "/tasks/1" };

    it("sends the first batch itself and hands each other batch on", async () => {
      const team = await teamWithDevices(PUSH_BATCH * 2 + 1);
      const { calls, fetchFn } = stubFetch();
      const handed: PushBatch[] = [];
      const result = await sendPushes(
        db(),
        keys,
        { teamId: team.teamId, memberIds: [team.internId], message },
        NOON,
        fetchFn,
        async (batch) => {
          handed.push(batch);
        },
      );
      expect(calls).toHaveLength(PUSH_BATCH);
      expect(handed.map((batch) => batch.subscriptions.length)).toEqual([PUSH_BATCH, 1]);
      expect(handed.every((batch) => batch.teamId === team.teamId)).toBe(true);
      expect(handed[0]?.message).toEqual(message);
      // Nobody gets two: the batches don't overlap.
      const endpoints = [
        ...calls.map((c) => c.url),
        ...handed.flatMap((batch) => batch.subscriptions.map((sub) => sub.endpoint)),
      ];
      expect(new Set(endpoints).size).toBe(PUSH_BATCH * 2 + 1);
      expect(result).toEqual({ sent: PUSH_BATCH * 2 + 1, removed: 0, handedOn: PUSH_BATCH + 1 });
    });

    it("a batch that can't be handed on doesn't stop the others", async () => {
      const team = await teamWithDevices(PUSH_BATCH * 3);
      const { fetchFn } = stubFetch();
      let tries = 0;
      const result = await sendPushes(
        db(),
        keys,
        { teamId: team.teamId, memberIds: [team.internId], message },
        NOON,
        fetchFn,
        async () => {
          tries += 1;
          if (tries === 1) throw new Error("Binding unavailable");
        },
      );
      expect(tries).toBe(2);
      expect(result.handedOn).toBe(PUSH_BATCH);
    });

    it("with nowhere to hand them, sends every batch itself, one after another", async () => {
      const team = await teamWithDevices(PUSH_BATCH + 2);
      let open = 0;
      let mostAtOnce = 0;
      const result = await sendPushes(
        db(),
        keys,
        { teamId: team.teamId, memberIds: [team.internId], message },
        NOON,
        async () => {
          open += 1;
          mostAtOnce = Math.max(mostAtOnce, open);
          await new Promise((resolve) => setTimeout(resolve, 1));
          open -= 1;
          return { status: 201 };
        },
      );
      expect(result).toEqual({ sent: PUSH_BATCH + 2, removed: 0, handedOn: 0 });
      expect(mostAtOnce).toBeLessThanOrEqual(PUSH_BATCH);
    });

    it("a handed-on batch is sent, and gone devices are deleted for that team only", async () => {
      const team = await makeTeam();
      const other = await makeTeam();
      const mine = await subscribe(team, team.internId);
      const theirs = await subscribe(other, other.internId);
      const sent: string[] = [];
      const result = await sendPushBatch(
        db(),
        keys,
        {
          teamId: team.teamId,
          // The other team's device sneaks into this team's batch, with an address that isn't a push service.
          subscriptions: [
            { endpoint: mine.endpoint, p256dh: mine.browser.p256dh, auth: mine.browser.authB64 },
            {
              endpoint: theirs.endpoint,
              p256dh: theirs.browser.p256dh,
              auth: theirs.browser.authB64,
            },
            { endpoint: "https://evil.example/collect", p256dh: mine.browser.p256dh, auth: "x" },
          ],
          message,
        },
        NOON,
        async (url) => {
          sent.push(url);
          return { status: 410 };
        },
      );
      expect(sent).not.toContain("https://evil.example/collect");
      expect(result.sent).toBe(2);
      const left = await db()
        .select({ endpoint: pushSubscriptions.endpoint })
        .from(pushSubscriptions);
      expect(left.map((row) => row.endpoint)).not.toContain(mine.endpoint);
      expect(left.map((row) => row.endpoint)).toContain(theirs.endpoint);
    });
  });

  it("a push never carries what someone wrote: comments and check-ins say who and where only", async () => {
    const team = await makeTeam();
    const { browser } = await subscribe(team, team.internId);
    const { calls, fetchFn } = stubFetch();
    const pending: Promise<unknown>[] = [];
    await notify(
      { db: db(), keys, fetchFn, waitUntil: (work) => pending.push(work) },
      { teamId: team.teamId, actorId: team.adminId, memberIds: [team.internId] },
      {
        kind: "comment",
        title: "Admin",
        body: 'on "Draft 20 MCQs": the salary figures are in the sheet',
        pushBody: 'commented on "Draft 20 MCQs"',
        link: "/tasks/1",
      },
      NOON,
    );
    await Promise.all(pending);
    const pushed = JSON.parse(
      await decrypt(calls[0]?.init.body as Uint8Array, {
        privateKey: browser.pair.privateKey,
        publicRaw: browser.publicRaw,
        auth: browser.auth,
      }),
    ) as { body: string };
    expect(pushed.body).toBe('commented on "Draft 20 MCQs"');
    // The inbox keeps the words.
    const inbox = await as(team.internId, "/api/notifications");
    expect(JSON.stringify(await inbox.json())).toContain("salary figures");
  });

  it("notify() pushes inside waitUntil, without holding up the save", async () => {
    const team = await makeTeam();
    await subscribe(team, team.internId);
    const { calls, fetchFn } = stubFetch();
    const pending: Promise<unknown>[] = [];
    const runtime: Runtime = {
      db: db(),
      keys,
      fetchFn,
      waitUntil: (work) => pending.push(work),
    };
    await notify(
      runtime,
      { teamId: team.teamId, actorId: team.adminId, memberIds: [team.internId, team.adminId] },
      { kind: "assigned", title: "Admin", body: "b", link: "/tasks/1" },
      NOON,
    );
    expect(pending).toHaveLength(1);
    await Promise.all(pending);
    // Only the intern: the admin did it.
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toContain(team.internId);
  });

  it("a failed push never reaches the person who took the action", async () => {
    const team = await makeTeam();
    await subscribe(team, team.internId);
    const pending: Promise<unknown>[] = [];
    const brokenDb = db();
    const runtime: Runtime = {
      db: brokenDb,
      keys: { ...keys, VAPID_PUBLIC_KEY: "bad!" },
      waitUntil: (work) => pending.push(work),
    };
    const sent = await notify(
      runtime,
      { teamId: team.teamId, actorId: null, memberIds: [team.internId] },
      { kind: "summary", title: "T" },
      NOON,
    );
    expect(sent).toEqual([team.internId]);
    await expect(Promise.all(pending)).resolves.toBeDefined();
  });
});

describe("the devices API", () => {
  const body = (browser: Awaited<ReturnType<typeof fakeBrowser>>, name = "abc") => ({
    endpoint: `https://fcm.googleapis.com/fcm/send/${name}`,
    keys: { p256dh: browser.p256dh, auth: browser.authB64 },
  });

  const status = async (who: string) =>
    (await (await as(who, "/api/devices/push")).json()) as PushStatusResponse;

  it("saves this browser's subscription for this session and reports it", async () => {
    const team = await makeTeam();
    expect(await status(team.internId)).toEqual({
      publicKey: env.VAPID_PUBLIC_KEY,
      subscribed: false,
    });
    const res = await as(team.internId, "/api/devices", {
      body: body(await fakeBrowser(), `save-${team.internId}`),
    });
    expect(res.status).toBe(201);
    expect((await status(team.internId)).subscribed).toBe(true);

    const rows = await db()
      .select()
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.memberId, team.internId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ platform: "web", teamId: team.teamId });
  });

  it("subscribing again replaces it rather than adding another", async () => {
    const team = await makeTeam();
    const browser = await fakeBrowser();
    await as(team.internId, "/api/devices", { body: body(browser, `one-${team.internId}`) });
    await as(team.internId, "/api/devices", { body: body(browser, `two-${team.internId}`) });
    const rows = await db()
      .select()
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.memberId, team.internId));
    expect(rows.map((r) => r.endpoint)).toEqual([
      `https://fcm.googleapis.com/fcm/send/two-${team.internId}`,
    ]);
  });

  it("a browser passed to someone else stops alerting the first person", async () => {
    const team = await makeTeam();
    const browser = await fakeBrowser();
    const shared = body(browser, `shared-${team.teamId}`);
    await as(team.internId, "/api/devices", { body: shared });
    await as(team.adminId, "/api/devices", { body: shared });
    const rows = await db()
      .select()
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.endpoint, shared.endpoint));
    expect(rows.map((r) => r.memberId)).toEqual([team.adminId]);
  });

  it.each([
    ["an address that isn't a push service", { endpoint: "https://evil.example/x" }],
    ["plain http", { endpoint: "http://fcm.googleapis.com/x" }],
    ["short keys", { keys: { p256dh: "abc", auth: "abc" } }],
    ["no keys", { keys: undefined }],
  ])("refuses %s", async (_name, change) => {
    const team = await makeTeam();
    const res = await as(team.internId, "/api/devices", {
      body: { ...body(await fakeBrowser()), ...change },
    });
    expect(res.status).toBe(400);
  });

  it("turning it off removes this browser only", async () => {
    const team = await makeTeam();
    await subscribe(team, team.internId, "other-device");
    await as(team.internId, "/api/devices", {
      body: body(await fakeBrowser(), `here-${team.internId}`),
    });
    const res = await as(team.internId, "/api/devices", { method: "DELETE", body: {} });
    expect(res.status).toBe(200);
    expect((await status(team.internId)).subscribed).toBe(false);
    const rows = await db()
      .select()
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.memberId, team.internId));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.endpoint).toContain("other-device");
  });

  it("signing out removes this browser's subscription and leaves other devices", async () => {
    const team = await makeTeam();
    await subscribe(team, team.internId, "keep");
    const session = await signIn(team.internId);
    const auth = { authorization: `Bearer ${session.token}` };
    await call("/api/devices", {
      body: body(await fakeBrowser(), `gone-${team.internId}`),
      headers: auth,
    });
    await call("/api/auth/signout", { body: {}, headers: auth });
    const rows = await db()
      .select()
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.memberId, team.internId));
    expect(rows.map((r) => r.endpoint)).toEqual([
      `https://fcm.googleapis.com/fcm/send/keep-${team.internId}`,
    ]);
    const remaining = await db().select().from(sessions).where(eq(sessions.id, session.row.id));
    expect(remaining).toEqual([]);
  });

  it("revoking someone removes every subscription they have", async () => {
    const team = await makeTeam();
    await subscribe(team, team.internId, "a");
    await subscribe(team, team.internId, "b");
    await as(team.adminId, `/api/members/${team.internId}/revoke`, { body: {} });
    const rows = await db()
      .select()
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.memberId, team.internId));
    expect(rows).toEqual([]);
  });

  it("needs a session", async () => {
    expect((await call("/api/devices/push")).status).toBe(401);
    expect((await call("/api/devices", { method: "DELETE", body: {} })).status).toBe(401);
  });

  it("the Team screen can see who has it on", async () => {
    const team = await makeTeam();
    await subscribe(team, team.internId);
    const res = await as(team.adminId, "/api/team");
    const { members: list } = (await res.json()) as {
      members: { id: string; notificationsOn: boolean }[];
    };
    expect(list.find((m) => m.id === team.internId)?.notificationsOn).toBe(true);
    expect(list.find((m) => m.id === team.adminId)?.notificationsOn).toBe(false);
  });
});

describe("the VAPID key stays secret", () => {
  it("only the public key is ever returned", async () => {
    const team = await makeTeam();
    const res = await as(team.internId, "/api/devices/push");
    const raw = await res.text();
    expect(raw).toContain(env.VAPID_PUBLIC_KEY);
    expect(raw).not.toContain(env.VAPID_PRIVATE_KEY);
  });
});

describe("connections", () => {
  it("lets go of every response, as Workers allows only 6 open at once", async () => {
    const team = await makeTeam();
    await subscribe(team, team.internId, "a");
    await subscribe(team, team.internId, "b");
    let cancelled = 0;
    await sendPushes(
      db(),
      keys,
      {
        teamId: team.teamId,
        memberIds: [team.internId],
        message: { title: "T", body: null, link: null },
      },
      NOON,
      async () => ({
        status: 201,
        body: {
          cancel: async () => {
            cancelled += 1;
          },
        },
      }),
    );
    expect(cancelled).toBe(2);
  });

  it("really can send through the runtime's own fetch", async () => {
    const team = await makeTeam();
    await subscribe(team, team.internId);
    const calls: { url: string; method: string | undefined }[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method });
      return new Response("created", { status: 201 });
    }) as typeof fetch;
    try {
      const result = await sendPushes(
        db(),
        keys,
        {
          teamId: team.teamId,
          memberIds: [team.internId],
          message: { title: "T", body: null, link: null },
        },
        NOON,
      );
      expect(result).toEqual({ sent: 1, removed: 0, handedOn: 0 });
      expect(calls[0]?.method).toBe("POST");
    } finally {
      globalThis.fetch = real;
    }
  });
});

describe("handing batches on", () => {
  it("uses the PUSH_BATCH binding when the Worker has one, and nothing otherwise", async () => {
    expect(pushBatchSender({})).toBeUndefined();
    const sent: PushBatch[] = [];
    const later = pushBatchSender({
      PUSH_BATCH: {
        send: async (batch: PushBatch) => {
          sent.push(batch);
          return 1;
        },
      },
    });
    const batch = {
      teamId: "t",
      subscriptions: [],
      message: { title: "T", body: null, link: null },
    };
    await later?.(batch);
    expect(sent).toEqual([batch]);
  });

  it("the entrypoint that sends them is exported for the binding to find", async () => {
    const worker = await import("../src/index");
    expect(typeof worker.PushBatches).toBe("function");
  });
});
