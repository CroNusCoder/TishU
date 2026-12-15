import { env } from "cloudflare:workers";
import {
  BILLING_ERRORS,
  BILLING_GRACE_MS,
  BILLING_RENEWAL_SLACK_MS,
  billingLinkResponseSchema,
  billingResponseSchema,
  meResponseSchema,
  planInForce,
  usageResponseSchema,
} from "@tishu/shared";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decide, type TeamBilling } from "../src/billing/apply";
import { billingConfig, billingMode } from "../src/billing/config";
import {
  isOwnCheckoutLink,
  isPaddleLink,
  paddleSubscriptionSchema,
  signPaddle,
  verifyPaddleSignature,
} from "../src/billing/paddle";
import { billingEvents, teams } from "../src/db/schema";
import { knownErrorCodes } from "../src/lib/errors";
import {
  CUSTOMER,
  OTHER_PRICE,
  subscriptionEvent,
  TEAM_PRICE,
  transactionCompleted,
} from "./fixtures/paddle/events";
import { as, db, errorBody, fetchWorker, makeTeam } from "./helpers";

// Step 5.05. Paddle at a stand-in address (vitest.config.ts): webhooks are signed here with the test secret, and
// calls out to its API are mocked.

const DAY = 24 * 60 * 60 * 1000;
const WEBHOOK = "https://tishu.test/api/billing/webhook";

afterEach(() => {
  vi.restoreAllMocks();
});

const alnum = (n: number) =>
  Array.from(
    crypto.getRandomValues(new Uint8Array(n)),
    (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36],
  ).join("");
const newEventId = () => `evt_${alnum(26)}`;
const newSubscriptionId = () => `sub_${alnum(26)}`;

async function post(
  body: unknown,
  options: { secret?: string; at?: number; header?: string } = {},
) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const ts = String(Math.floor((options.at ?? Date.now()) / 1000));
  const h1 = await signPaddle(options.secret ?? env.PADDLE_WEBHOOK_SECRET, ts, text);
  return fetchWorker(WEBHOOK, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "paddle-signature": options.header ?? `ts=${ts};h1=${h1}`,
    },
    body: text,
  });
}

async function teamRow(teamId: string) {
  const [row] = await db().select().from(teams).where(eq(teams.id, teamId));
  if (!row) throw new Error("no team");
  return row;
}

const eventsFor = (teamId: string) =>
  db().select().from(billingEvents).where(eq(billingEvents.teamId, teamId));

/** A team on the free plan, as a new self-serve team is. */
async function freeTeam(name: string) {
  const t = await makeTeam(name);
  await db().update(teams).set({ plan: "free", planUntil: null }).where(eq(teams.id, t.teamId));
  return t;
}

describe("configuration", () => {
  const full = {
    ENVIRONMENT: "staging",
    BILLING_PROVIDER: "paddle",
    PADDLE_ENV: "sandbox",
    PADDLE_API_KEY: "key",
    PADDLE_WEBHOOK_SECRET: "secret",
    PADDLE_CLIENT_TOKEN: "test_abc",
    PADDLE_PRICE_TEAM: "pri_x",
    APP_ORIGIN: "https://app.example.com",
    BILLING_PAY_ORIGIN: "https://pay.example.com/",
  };

  it("is test mode off production and live mode only in production", () => {
    expect(billingMode("local", "sandbox")).toBe("test");
    expect(billingMode("staging", "sandbox")).toBe("test");
    expect(billingMode("staging", "live")).toBeNull();
    expect(billingMode("production", "live")).toBe("live");
    expect(billingMode("production", "sandbox")).toBeNull();
    expect(billingMode("production", undefined)).toBeNull();
  });

  it("is on only with every piece, and talks to Paddle's sandbox in test mode", () => {
    expect(billingConfig(full)).toMatchObject({
      mode: "test",
      apiUrl: "https://sandbox-api.paddle.com",
      payOrigin: "https://pay.example.com",
    });
    for (const key of Object.keys(full).filter((k) => k !== "ENVIRONMENT")) {
      expect(billingConfig({ ...full, [key]: "" }), key).toBeNull();
    }
  });

  it("uses the live API in production and never a stand-in there", () => {
    const live = {
      ...full,
      ENVIRONMENT: "production",
      PADDLE_ENV: "live",
      PADDLE_CLIENT_TOKEN: "live_abc",
      PADDLE_API_URL: "https://paddle.test",
    };
    expect(billingConfig(live)).toMatchObject({ mode: "live", apiUrl: "https://api.paddle.com" });
  });

  it("refuses a token for the other mode, and a checkout page on the app's own origin", () => {
    expect(billingConfig({ ...full, PADDLE_CLIENT_TOKEN: "live_abc" })).toBeNull();
    expect(billingConfig({ ...full, BILLING_PAY_ORIGIN: full.APP_ORIGIN })).toBeNull();
    expect(billingConfig({ ...full, BILLING_PAY_ORIGIN: "http://pay.example.com" })).toBeNull();
  });
});

it("explains every billing error in plain words", () => {
  for (const code of BILLING_ERRORS) expect(knownErrorCodes()).toContain(code);
});

describe("signature", () => {
  const body = '{"event_id":"evt_1"}';
  const now = Date.UTC(2026, 11, 15, 10, 0, 0);
  const ts = String(now / 1000);

  it("accepts Paddle's signature, and any one of several during a key change", async () => {
    const h1 = await signPaddle("secret", ts, body);
    expect(await verifyPaddleSignature("secret", `ts=${ts};h1=${h1}`, body, now)).toBe(true);
    const other = "0".repeat(64);
    expect(await verifyPaddleSignature("secret", `ts=${ts};h1=${other};h1=${h1}`, body, now)).toBe(
      true,
    );
  });

  it("refuses a changed body, another secret, an old time, and a missing or malformed header", async () => {
    const h1 = await signPaddle("secret", ts, body);
    const header = `ts=${ts};h1=${h1}`;
    expect(await verifyPaddleSignature("secret", header, `${body} `, now)).toBe(false);
    expect(await verifyPaddleSignature("other", header, body, now)).toBe(false);
    expect(await verifyPaddleSignature("secret", header, body, now + 60_000)).toBe(false);
    expect(await verifyPaddleSignature("secret", undefined, body, now)).toBe(false);
    expect(await verifyPaddleSignature("secret", `h1=${h1}`, body, now)).toBe(false);
    expect(await verifyPaddleSignature("secret", `ts=${ts}`, body, now)).toBe(false);
    expect(await verifyPaddleSignature("", header, body, now)).toBe(false);
  });
});

describe("what an event does to a team", () => {
  const team: TeamBilling = {
    id: "t",
    plan: "free",
    planUntil: null,
    billingStatus: null,
    billingCustomerId: null,
    billingSubscriptionId: null,
    billingRenewsAt: null,
    billingCancelsAt: null,
    billingGraceUntil: null,
    billingEventAt: null,
  };
  const at = Date.UTC(2026, 11, 1);
  const sub = (over: Partial<Parameters<typeof subscriptionEvent>[0]>) =>
    paddleSubscriptionSchema.parse(
      subscriptionEvent({
        eventId: "evt_x",
        type: "subscription.created",
        status: "active",
        teamId: "t",
        occurredAt: at,
        ...over,
      }).data,
    );

  it("ignores an event older than the last one applied", () => {
    expect(decide(sub({}), { ...team, billingEventAt: at + 1 }, at, TEAM_PRICE).outcome).toBe(
      "stale",
    );
  });

  it("ignores a price that isn't the Team plan's", () => {
    expect(decide(sub({ priceId: OTHER_PRICE }), team, at, TEAM_PRICE).outcome).toBe(
      "unknown_price",
    );
  });

  it("keeps a running subscription when a second one arrives", () => {
    const paying = {
      ...team,
      billingStatus: "active" as const,
      billingSubscriptionId: newSubscriptionId(),
    };
    expect(decide(sub({}), paying, at, TEAM_PRICE).outcome).toBe("other_subscription");
    // Once the first has ended, a new one may take over.
    expect(decide(sub({}), { ...paying, billingStatus: "canceled" }, at, TEAM_PRICE).outcome).toBe(
      "applied",
    );
  });

  it("starts the grace at the first failure and doesn't extend it on later retries", () => {
    const first = decide(sub({ status: "past_due" }), team, at, TEAM_PRICE).patch;
    expect(first?.billingGraceUntil).toBe(at + BILLING_GRACE_MS);
    const later = decide(
      sub({ status: "past_due" }),
      { ...team, billingStatus: "past_due", billingGraceUntil: at + BILLING_GRACE_MS },
      at + 3 * DAY,
      TEAM_PRICE,
    ).patch;
    expect(later?.billingGraceUntil).toBe(at + BILLING_GRACE_MS);
  });
});

describe("recorded webhooks", () => {
  it("upgrade: a new subscription puts the team on the Team plan until the period ends", async () => {
    const t = await freeTeam("Upgrade");
    const sub = newSubscriptionId();
    const now = Date.now();
    const periodEnd = now + 30 * DAY;
    const event = subscriptionEvent({
      eventId: newEventId(),
      type: "subscription.created",
      status: "active",
      teamId: t.teamId,
      occurredAt: now - 1000,
      periodStart: now - 1000,
      periodEnd,
      subscriptionId: sub,
    });
    const res = await post(event);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, duplicate: false });

    const row = await teamRow(t.teamId);
    expect(row).toMatchObject({
      plan: "team",
      planUntil: Date.parse(new Date(periodEnd).toISOString()) + BILLING_RENEWAL_SLACK_MS,
      billingStatus: "active",
      billingCustomerId: CUSTOMER,
      billingSubscriptionId: sub,
      billingGraceUntil: null,
    });
    const usage = usageResponseSchema.parse(await (await as(t.adminId, "/api/team/usage")).json());
    expect(usage.plan).toBe("team");
    const [kept] = await eventsFor(t.teamId);
    expect(kept).toMatchObject({
      type: "subscription.created",
      outcome: "applied",
      provider: "paddle",
    });
    expect(JSON.parse(kept?.payload ?? "{}")).toEqual(event);
  });

  it("renewal: the next period moves the plan's end forward", async () => {
    const t = await freeTeam("Renewal");
    const sub = newSubscriptionId();
    const now = Date.now();
    const start = now - 31 * DAY;
    await post(
      subscriptionEvent({
        eventId: newEventId(),
        type: "subscription.created",
        status: "active",
        teamId: t.teamId,
        occurredAt: start,
        periodStart: start,
        periodEnd: start + 30 * DAY,
        subscriptionId: sub,
      }),
    );
    const nextEnd = start + 60 * DAY;
    const res = await post(
      subscriptionEvent({
        eventId: newEventId(),
        type: "subscription.updated",
        status: "active",
        teamId: t.teamId,
        occurredAt: now - 1000,
        periodStart: start + 30 * DAY,
        periodEnd: nextEnd,
        subscriptionId: sub,
      }),
    );
    expect(res.status).toBe(200);
    const row = await teamRow(t.teamId);
    expect(row.planUntil).toBe(nextEnd + BILLING_RENEWAL_SLACK_MS);
    expect(row.billingRenewsAt).toBe(nextEnd);
    // The receipt's transaction is recorded against the team too; it changes nothing.
    const receipt = await post(transactionCompleted(newEventId(), t.teamId, now));
    expect(receipt.status).toBe(200);
    const kept = await eventsFor(t.teamId);
    expect(kept.map((e) => e.outcome).sort()).toEqual(["applied", "applied", "recorded"]);
  });

  it("failed payment: a grace period with a banner for the owner, then the free plan's limits, nothing deleted", async () => {
    const t = await freeTeam("Past due");
    const sub = newSubscriptionId();
    const now = Date.now();
    const created = subscriptionEvent({
      eventId: newEventId(),
      type: "subscription.created",
      status: "active",
      teamId: t.teamId,
      occurredAt: now - 40 * DAY,
      periodStart: now - 40 * DAY,
      periodEnd: now - 10 * DAY,
      subscriptionId: sub,
    });
    // Received late on purpose is fine: what counts is the order events happened in, not when they arrive.
    await post(created);
    const failedAt = now - 2000;
    const res = await post(
      subscriptionEvent({
        eventId: newEventId(),
        type: "subscription.past_due",
        status: "past_due",
        teamId: t.teamId,
        occurredAt: failedAt,
        periodStart: now - 10 * DAY,
        periodEnd: now + 20 * DAY,
        subscriptionId: sub,
      }),
    );
    expect(res.status).toBe(200);
    const row = await teamRow(t.teamId);
    const graceUntil = Date.parse(new Date(failedAt).toISOString()) + BILLING_GRACE_MS;
    expect(row).toMatchObject({
      plan: "team",
      billingStatus: "past_due",
      billingGraceUntil: graceUntil,
    });
    expect(row.planUntil).toBe(graceUntil);

    const ownerMe = meResponseSchema.parse(await (await as(t.adminId, "/api/me")).json());
    expect(ownerMe.billing).toEqual({ graceUntil });
    const leadMe = meResponseSchema.parse(await (await as(t.memberId, "/api/me")).json());
    expect(leadMe.billing).toBeNull();

    const billing = billingResponseSchema.parse(await (await as(t.adminId, "/api/billing")).json());
    expect(billing).toMatchObject({
      status: "past_due",
      graceUntil,
      canUpgrade: false,
      canManage: true,
    });

    // After the grace, the plan reads as free. The team's members are all still there.
    expect(planInForce(row.plan, row.planUntil, graceUntil + 1)).toBe("free");
    const team = await (await as(t.adminId, "/api/team")).json();
    expect(
      Array.isArray(team) ? team.length : (team as { members: unknown[] }).members.length,
    ).toBeGreaterThan(0);
  });

  it("cancellation: scheduled first, then the free plan once it takes effect", async () => {
    const t = await freeTeam("Cancel");
    const sub = newSubscriptionId();
    const now = Date.now();
    const periodEnd = now + 10 * DAY;
    await post(
      subscriptionEvent({
        eventId: newEventId(),
        type: "subscription.created",
        status: "active",
        teamId: t.teamId,
        occurredAt: now - 20 * DAY,
        periodStart: now - 20 * DAY,
        periodEnd,
        subscriptionId: sub,
      }),
    );
    await post(
      subscriptionEvent({
        eventId: newEventId(),
        type: "subscription.updated",
        status: "active",
        teamId: t.teamId,
        occurredAt: now - 5 * DAY,
        periodStart: now - 20 * DAY,
        periodEnd,
        subscriptionId: sub,
        scheduledCancelAt: periodEnd,
      }),
    );
    let billing = billingResponseSchema.parse(await (await as(t.adminId, "/api/billing")).json());
    expect(billing.cancelsAt).toBe(Date.parse(new Date(periodEnd).toISOString()));
    expect((await teamRow(t.teamId)).plan).toBe("team");

    const res = await post(
      subscriptionEvent({
        eventId: newEventId(),
        type: "subscription.canceled",
        status: "canceled",
        teamId: t.teamId,
        occurredAt: now - 1000,
        subscriptionId: sub,
      }),
    );
    expect(res.status).toBe(200);
    expect(await teamRow(t.teamId)).toMatchObject({
      plan: "free",
      planUntil: null,
      billingStatus: "canceled",
    });
    billing = billingResponseSchema.parse(await (await as(t.adminId, "/api/billing")).json());
    expect(billing).toMatchObject({
      status: "canceled",
      canUpgrade: true,
      canManage: true,
      cancelsAt: null,
    });
  });

  it("a repeated event is acknowledged and applied once", async () => {
    const t = await freeTeam("Repeat");
    const event = subscriptionEvent({
      eventId: newEventId(),
      type: "subscription.created",
      status: "active",
      teamId: t.teamId,
      occurredAt: Date.now() - 1000,
      subscriptionId: newSubscriptionId(),
    });
    expect(await (await post(event)).json()).toEqual({ ok: true, duplicate: false });
    // Change the team by hand: the repeat must not put it back.
    await db().update(teams).set({ plan: "free" }).where(eq(teams.id, t.teamId));
    const again = await post(event);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ ok: true, duplicate: true });
    expect((await teamRow(t.teamId)).plan).toBe("free");
    expect(await eventsFor(t.teamId)).toHaveLength(1);
  });

  it("a bad signature is refused and nothing is recorded or changed", async () => {
    const t = await freeTeam("Forged");
    const event = subscriptionEvent({
      eventId: newEventId(),
      type: "subscription.created",
      status: "active",
      teamId: t.teamId,
      occurredAt: Date.now(),
      subscriptionId: newSubscriptionId(),
    });
    const forged = await post(event, { secret: "not-the-secret" });
    expect(forged.status).toBe(401);
    expect(await forged.json()).toEqual(errorBody("bad_signature"));
    const unsigned = await post(event, { header: "" });
    expect(unsigned.status).toBe(401);
    const old = await post(event, { at: Date.now() - 10 * 60 * 1000 });
    expect(old.status).toBe(401);
    expect((await teamRow(t.teamId)).plan).toBe("free");
    expect(await eventsFor(t.teamId)).toHaveLength(0);
  });

  it("an older event arriving late doesn't undo a newer one", async () => {
    const t = await freeTeam("Late");
    const sub = newSubscriptionId();
    const now = Date.now();
    await post(
      subscriptionEvent({
        eventId: newEventId(),
        type: "subscription.canceled",
        status: "canceled",
        teamId: t.teamId,
        occurredAt: now - 1000,
        subscriptionId: sub,
      }),
    );
    const late = await post(
      subscriptionEvent({
        eventId: newEventId(),
        type: "subscription.created",
        status: "active",
        teamId: t.teamId,
        occurredAt: now - 30 * DAY,
        subscriptionId: sub,
      }),
    );
    expect(late.status).toBe(200);
    expect((await teamRow(t.teamId)).plan).toBe("free");
    expect((await eventsFor(t.teamId)).map((e) => e.outcome).sort()).toEqual(["applied", "stale"]);
  });

  it("an event for no known team is kept and changes nothing", async () => {
    const eventId = newEventId();
    const res = await post(
      subscriptionEvent({
        eventId,
        type: "subscription.created",
        status: "active",
        teamId: "01NOSUCHTEAM0000000000000",
        occurredAt: Date.now(),
        subscriptionId: newSubscriptionId(),
      }),
    );
    expect(res.status).toBe(200);
    const [kept] = await db()
      .select()
      .from(billingEvents)
      .where(eq(billingEvents.eventId, eventId));
    expect(kept).toMatchObject({ outcome: "no_team", teamId: null });
  });

  it("refuses a body that isn't an event", async () => {
    expect((await post("not json")).status).toBe(400);
    expect((await post({ hello: "world" })).status).toBe(400);
  });
});

describe("owner routes", () => {
  type Call = { url: string; headers: Headers; body: Record<string, unknown> };

  function mockPaddle(answer: (url: string) => Response) {
    const calls: Call[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.startsWith("https://paddle.test/")) throw new Error(`Unexpected fetch to ${url}`);
      calls.push({
        url,
        headers: new Headers(init?.headers),
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      });
      return answer(url);
    });
    return calls;
  }

  const txn = `txn_${"a".repeat(26)}`;

  it("are the owner's alone", async () => {
    const t = await freeTeam("Owner only");
    for (const id of [t.memberId, t.internId]) {
      expect((await as(id, "/api/billing")).status).toBe(404);
      expect((await as(id, "/api/billing/checkout", { method: "POST", body: {} })).status).toBe(
        404,
      );
      expect((await as(id, "/api/billing/portal", { method: "POST", body: {} })).status).toBe(404);
    }
  });

  it("checkout: a Paddle transaction for the Team price, tied to the team, opening on the checkout page", async () => {
    const t = await freeTeam("Checkout");
    const calls = mockPaddle(() =>
      Response.json({
        data: { id: txn, checkout: { url: `https://pay.tishu.test/pay?_ptxn=${txn}` } },
      }),
    );
    const res = await as(t.adminId, "/api/billing/checkout", { method: "POST", body: {} });
    expect(res.status).toBe(200);
    expect(billingLinkResponseSchema.parse(await res.json()).url).toBe(
      `https://pay.tishu.test/pay?_ptxn=${txn}`,
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://paddle.test/transactions");
    expect(calls[0]?.headers.get("authorization")).toBe(`Bearer ${env.PADDLE_API_KEY}`);
    expect(calls[0]?.body).toEqual({
      items: [{ price_id: TEAM_PRICE, quantity: 1 }],
      custom_data: { team_id: t.teamId },
      collection_mode: "automatic",
      checkout: { url: "https://pay.tishu.test/pay" },
    });
  });

  it("checkout: refuses a link Paddle returns for somewhere else, and Paddle's errors", async () => {
    const t = await freeTeam("Bad link");
    mockPaddle(() =>
      Response.json({ data: { id: txn, checkout: { url: `https://evil.test/pay?_ptxn=${txn}` } } }),
    );
    const bad = await as(t.adminId, "/api/billing/checkout", { method: "POST", body: {} });
    expect(bad.status).toBe(503);
    expect(await bad.json()).toEqual(errorBody("billing_provider_error"));
    vi.restoreAllMocks();
    mockPaddle(() => Response.json({ error: { code: "forbidden" } }, { status: 403 }));
    expect(
      (await as(t.adminId, "/api/billing/checkout", { method: "POST", body: {} })).status,
    ).toBe(503);
  });

  it("checkout: not for a team already on a paid plan", async () => {
    const paying = await makeTeam("Granted");
    const res = await as(paying.adminId, "/api/billing/checkout", { method: "POST", body: {} });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual(errorBody("billing_already_paid"));
    const billing = billingResponseSchema.parse(
      await (await as(paying.adminId, "/api/billing")).json(),
    );
    expect(billing).toMatchObject({
      enabled: true,
      mode: "test",
      status: "none",
      canUpgrade: false,
    });
  });

  it("portal: Paddle's customer portal for the team's subscription, only after a payment", async () => {
    const t = await freeTeam("Portal");
    const none = await as(t.adminId, "/api/billing/portal", { method: "POST", body: {} });
    expect(none.status).toBe(409);
    expect(await none.json()).toEqual(errorBody("billing_no_customer"));

    const sub = newSubscriptionId();
    await post(
      subscriptionEvent({
        eventId: newEventId(),
        type: "subscription.created",
        status: "active",
        teamId: t.teamId,
        occurredAt: Date.now() - 1000,
        subscriptionId: sub,
      }),
    );
    const portal = "https://sandbox-customer-portal.paddle.com/cpl_x?action=overview&token=abc";
    const calls = mockPaddle(() =>
      Response.json({
        data: { id: "cpls_x", urls: { general: { overview: portal }, subscriptions: [] } },
      }),
    );
    const res = await as(t.adminId, "/api/billing/portal", { method: "POST", body: {} });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: portal });
    expect(calls[0]?.url).toBe(`https://paddle.test/customers/${CUSTOMER}/portal-sessions`);
    expect(calls[0]?.body).toEqual({ subscription_ids: [sub] });
  });

  it("only hands out checkout and portal links it recognises", () => {
    const config = billingConfig(env);
    if (!config) throw new Error("billing should be on in tests");
    expect(isOwnCheckoutLink(`https://pay.tishu.test/pay?_ptxn=${txn}`, config)).toBe(true);
    expect(isOwnCheckoutLink(`https://pay.tishu.test/other?_ptxn=${txn}`, config)).toBe(false);
    expect(isOwnCheckoutLink("https://pay.tishu.test/pay?_ptxn=nope", config)).toBe(false);
    expect(isPaddleLink("https://customer-portal.paddle.com/x")).toBe(true);
    expect(isPaddleLink("https://paddle.com.evil.test/x")).toBe(false);
    expect(isPaddleLink("http://customer-portal.paddle.com/x")).toBe(false);
  });
});

describe("checkout page", () => {
  it("is served on its own hostname only, with Paddle's script and nothing else allowed", async () => {
    const res = await fetchWorker(`https://pay.tishu.test/pay?_ptxn=txn_${"a".repeat(26)}`);
    expect(res.status).toBe(200);
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toMatch(/script-src 'nonce-[A-Za-z0-9+/=]+' https:\/\/cdn\.paddle\.com/);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const html = await res.text();
    expect(html).toContain('src="https://cdn.paddle.com/paddle/v2/paddle.js"');
    expect(html).toContain('"sandbox":true');
    expect(html).toContain("https://app.tishu.test/admin/usage?paid=1");
    expect(html).not.toContain(env.PADDLE_API_KEY);
    expect(html).not.toContain(env.PADDLE_WEBHOOK_SECRET);
  });

  it("answers nothing else on that hostname: no API, no app", async () => {
    expect((await fetchWorker("https://pay.tishu.test/")).status).toBe(404);
    expect((await fetchWorker("https://pay.tishu.test/api/health")).status).toBe(404);
    expect((await fetchWorker("https://pay.tishu.test/pay", { method: "POST" })).status).toBe(404);
  });

  it("isn't on the app's hostname", async () => {
    const res = await fetchWorker("https://tishu.test/pay");
    expect(res.headers.get("content-security-policy") ?? "").not.toContain("cdn.paddle.com");
  });
});
