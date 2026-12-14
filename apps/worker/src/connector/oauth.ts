import { appOrigin } from "../auth/google";
import { createMiddleware } from "hono/factory";
import {
  authorizeRequestSchema,
  consentDecisionSchema,
  type AuthorizeRequest,
  type ConnectedAppsResponse,
  type ConnectorScope,
  type ConsentResponse,
  parseScopes,
} from "@tishu/shared";
import { and, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import type { Context } from "hono";
import { Hono } from "hono";
import { ulid } from "ulid";
import { ensure, allowed } from "../auth/permissions";
import { randomToken } from "../auth/sessions";
import { type Db, getDb } from "../db/client";
import {
  auditLog,
  connectorGrants,
  connectorTokens,
  members,
  oauthClients,
  oauthCodes,
} from "../db/schema";
import { sha256Hex } from "../lib/crypto";
import { apiError, describeError, parseJson } from "../lib/http";
import { log } from "../lib/log";
import { clientIp } from "../lib/rate-limit";
import type { AppEnv } from "../types";
import {
  ACCESS_TOKEN_MS,
  GRANT_IDLE_MS,
  HOUR_MS,
  mayUseConnector,
  REFRESH_TOKEN_MS,
} from "./caller";

// Step 3.01: TishU is the OAuth 2.1 authorisation server for its own MCP endpoint (docs/plans/3.01.md).
// - Discovery: RFC 9728 protected resource metadata and RFC 8414 server metadata.
// - Clients: a Client ID Metadata Document (an https client_id), or Dynamic Client Registration (RFC 7591).
//   Every client is public: no secrets, PKCE S256 always.
// - Consent: the web app's /oauth/authorize screen, signed in with the usual Google flow, calls /api/connector/consent.
// - Tokens: random, stored as SHA-256 hashes. Access 1 hour; refresh 30 days, used once, rotated. A refresh token used
//   a second time revokes the whole grant, as it may have been stolen.

const CODE_MS = 5 * 60 * 1000;
const CLIENT_DOC_MS = 24 * HOUR_MS;
const CLIENT_DOC_TIMEOUT_MS = 5000;
const CLIENT_DOC_MAX_BYTES = 16 * 1024;
const MAX_REDIRECT_URIS = 10;
/** A registered app nobody has approved is deleted after this long (cron). */
const UNUSED_CLIENT_MS = 7 * 24 * HOUR_MS;
const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/** The issuer and the MCP endpoint's address. The issuer is the app's own origin, as Claude reaches it. */
/** This app's address: the Vite dev server's locally (it proxies to the Worker), the Worker's own elsewhere. */
export const issuerOf = (c: Context) => appOrigin(c as Context<AppEnv>);
export const resourceOf = (c: Context) => `${issuerOf(c)}/mcp`;

// ---------------------------------------------------------------------------------------------------------------
// Discovery

export function protectedResourceMetadata(c: Context) {
  return {
    resource: resourceOf(c),
    authorization_servers: [issuerOf(c)],
    scopes_supported: ["read", "write"],
    bearer_methods_supported: ["header"],
    resource_name: "TishU",
  };
}

export function authorizationServerMetadata(c: Context) {
  const issuer = issuerOf(c);
  return {
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/api/oauth/token`,
    registration_endpoint: `${issuer}/api/oauth/register`,
    revocation_endpoint: `${issuer}/api/oauth/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: ["read", "write", "offline_access"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Clients

type Client = { id: string; name: string; redirectUris: string[] };

const isLoopback = (url: URL) => url.protocol === "http:" && LOOPBACK_HOSTS.includes(url.hostname);

/** https, or http on this computer (Claude Code waits on a local port). No fragments, no credentials. */
export function isAllowedRedirect(raw: string) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.hash || url.username || url.password || raw.length > 2048) return false;
  return url.protocol === "https:" || isLoopback(url);
}

/** Exact match, except that a loopback address may use any port (RFC 8252 §7.3). */
export function redirectMatches(registered: string[], given: string) {
  if (registered.includes(given)) return true;
  let url: URL;
  try {
    url = new URL(given);
  } catch {
    return false;
  }
  if (!isLoopback(url)) return false;
  return registered.some((raw) => {
    const reg = new URL(raw);
    return (
      isLoopback(reg) &&
      reg.hostname === url.hostname &&
      reg.pathname === url.pathname &&
      reg.search === url.search
    );
  });
}

const cleanName = (raw: unknown, fallback: string) => {
  const name =
    typeof raw === "string"
      ? Array.from(raw)
          .filter((ch) => ch.charCodeAt(0) > 0x1f && ch.charCodeAt(0) !== 0x7f)
          .join("")
          .trim()
      : "";
  return (name || fallback).slice(0, 100);
};

const isHttpsUrl = (raw: string) => {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && url.pathname !== "/" && !url.hash;
  } catch {
    return false;
  }
};

/** Reads a Client ID Metadata Document. Its `client_id` must be its own address. */
async function fetchClientDocument(clientId: string): Promise<Client | null> {
  let res: Response;
  try {
    res = await fetch(clientId, {
      headers: { accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(CLIENT_DOC_TIMEOUT_MS),
    });
  } catch (error) {
    log.warn("Couldn't fetch a client metadata document", {
      host: new URL(clientId).host,
      cause: describeError(error as Error),
    });
    return null;
  }
  if (!res.ok) return null;
  const length = Number(res.headers.get("content-length") ?? "0");
  if (length > CLIENT_DOC_MAX_BYTES) return null;
  const text = await res.text();
  if (text.length > CLIENT_DOC_MAX_BYTES) return null;
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof doc !== "object" || doc === null) return null;
  const record = doc as Record<string, unknown>;
  if (record.client_id !== clientId) return null;
  const uris = record.redirect_uris;
  if (
    !Array.isArray(uris) ||
    uris.length === 0 ||
    uris.length > MAX_REDIRECT_URIS ||
    !uris.every((u): u is string => typeof u === "string" && isAllowedRedirect(u))
  ) {
    return null;
  }
  return {
    id: clientId,
    name: cleanName(record.client_name, new URL(clientId).host),
    redirectUris: uris,
  };
}

/** A registered client, or a metadata document client, fetched again after a day. */
export async function findClient(db: Db, clientId: string, now: number): Promise<Client | null> {
  const [row] = await db.select().from(oauthClients).where(eq(oauthClients.id, clientId));
  if (row && (row.kind === "dcr" || (row.fetchedAt ?? 0) + CLIENT_DOC_MS > now)) {
    return { id: row.id, name: row.name, redirectUris: row.redirectUris };
  }
  if (!isHttpsUrl(clientId)) return null;
  const fetched = await fetchClientDocument(clientId);
  if (!fetched) return null;
  await db
    .insert(oauthClients)
    .values({
      id: fetched.id,
      kind: "cimd",
      name: fetched.name,
      redirectUris: fetched.redirectUris,
      fetchedAt: now,
      createdAt: now,
    })
    .onConflictDoUpdate({
      target: oauthClients.id,
      set: { name: fetched.name, redirectUris: fetched.redirectUris, fetchedAt: now },
    });
  return fetched;
}

// ---------------------------------------------------------------------------------------------------------------
// The public endpoints Claude calls: /api/oauth/register, /token, /revoke. They never read cookies.

export const oauth = new Hono<AppEnv>();

const oauthError = (c: Context, error: string, description: string, status: 400 | 401 = 400) =>
  c.json({ error, error_description: description }, status);

/** Per address, for every signed-out connector endpoint: these, the discovery documents and /mcp before its token. */
export const limitOAuth = createMiddleware<AppEnv>(async (c, next) => {
  if (!(await c.env.OAUTH_LIMIT.limit({ key: `oauth:${clientIp(c)}` })).success) {
    c.header("retry-after", "60");
    return c.json({ error: "rate_limited" }, 429);
  }
  await next();
});

oauth.use("*", limitOAuth, async (c, next) => {
  await next();
  // Browser-based MCP clients (such as the inspector) call these from their own page. No cookies are involved.
  c.header("access-control-allow-origin", "*");
});

oauth.options("*", (c) => {
  c.header("access-control-allow-methods", "POST");
  c.header("access-control-allow-headers", "content-type, authorization");
  c.header("access-control-max-age", "600");
  return c.body(null, 204);
});

oauth.post("/register", async (c) => {
  const body: unknown = await c.req.json().catch(() => null);
  if (typeof body !== "object" || body === null) {
    return oauthError(c, "invalid_client_metadata", "Send the client's metadata as JSON.");
  }
  const record = body as Record<string, unknown>;
  const uris = record.redirect_uris;
  if (
    !Array.isArray(uris) ||
    uris.length === 0 ||
    uris.length > MAX_REDIRECT_URIS ||
    !uris.every((u): u is string => typeof u === "string" && isAllowedRedirect(u))
  ) {
    return oauthError(
      c,
      "invalid_redirect_uri",
      "Redirect addresses must be https, or http on localhost.",
    );
  }
  const grantTypes = record.grant_types;
  if (
    grantTypes !== undefined &&
    (!Array.isArray(grantTypes) ||
      !grantTypes.every((g) => g === "authorization_code" || g === "refresh_token"))
  ) {
    return oauthError(c, "invalid_client_metadata", "Only authorization_code and refresh_token.");
  }
  const now = Date.now();
  const client = {
    id: ulid(now),
    kind: "dcr" as const,
    name: cleanName(record.client_name, "An app"),
    redirectUris: uris,
    fetchedAt: null,
    createdAt: now,
  };
  await getDb(c.env).insert(oauthClients).values(client);
  return c.json(
    {
      client_id: client.id,
      client_id_issued_at: Math.floor(now / 1000),
      client_name: client.name,
      redirect_uris: client.redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      // Every client is public: whatever was asked for, there is no secret.
      token_endpoint_auth_method: "none",
    },
    201,
  );
});

/** Form fields as strings. Token and revoke requests are form-encoded (RFC 6749). */
async function readForm(c: Context): Promise<Record<string, string> | null> {
  const type = c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (type !== "application/x-www-form-urlencoded") return null;
  const params = new URLSearchParams(await c.req.text());
  const out: Record<string, string> = {};
  for (const [key, value] of params) {
    // A parameter sent twice is an error (RFC 6749 §3.1).
    if (key in out) return null;
    out[key] = value;
  }
  return out;
}

async function pkceMatches(verifier: string, challenge: string) {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
  );
  let binary = "";
  for (const byte of digest) binary += String.fromCharCode(byte);
  const computed = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return computed === challenge;
}

/** A new access and refresh token pair for a grant. Returns the rows to insert and the body to send. */
async function issueTokens(grantId: string, scopes: ConnectorScope[], now: number) {
  const access = randomToken();
  const refresh = randomToken();
  return {
    rows: [
      {
        id: ulid(now),
        grantId,
        kind: "access" as const,
        tokenHash: await sha256Hex(access),
        expiresAt: now + ACCESS_TOKEN_MS,
        usedAt: null,
        createdAt: now,
      },
      {
        id: ulid(now),
        grantId,
        kind: "refresh" as const,
        tokenHash: await sha256Hex(refresh),
        expiresAt: now + REFRESH_TOKEN_MS,
        usedAt: null,
        createdAt: now,
      },
    ],
    body: {
      access_token: access,
      token_type: "Bearer",
      expires_in: ACCESS_TOKEN_MS / 1000,
      refresh_token: refresh,
      scope: scopes.join(" "),
    },
  };
}

const connectorAudit = (
  db: Db,
  grant: { id: string; teamId: string; memberId: string; clientName: string },
  action: "connector.approved" | "connector.revoked" | "connector.reused_token",
  now: number,
  actorId: string | null = grant.memberId,
) =>
  db.insert(auditLog).values({
    id: ulid(now),
    teamId: grant.teamId,
    actorId,
    source: action === "connector.revoked" && actorId !== grant.memberId ? "web" : "connector",
    action,
    targetKind: "connector_grant",
    targetId: grant.id,
    detail: { app: grant.clientName },
    at: now,
  });

oauth.post("/token", async (c) => {
  const form = await readForm(c);
  if (!form) return oauthError(c, "invalid_request", "Send a form-encoded token request.");
  const db = getDb(c.env);
  const now = Date.now();

  if (form.resource !== undefined && form.resource !== resourceOf(c)) {
    return oauthError(c, "invalid_target", "This server only issues tokens for its /mcp address.");
  }

  if (form.grant_type === "authorization_code") {
    const { code, code_verifier: verifier, redirect_uri: redirectUri, client_id: clientId } = form;
    if (!code || !verifier || !redirectUri || !clientId) {
      return oauthError(
        c,
        "invalid_request",
        "code, code_verifier, redirect_uri and client_id are needed.",
      );
    }
    // Deleted as it is read, so a code works once even when two requests race.
    const [row] = await db
      .delete(oauthCodes)
      .where(eq(oauthCodes.codeHash, await sha256Hex(code)))
      .returning();
    if (
      !row ||
      row.expiresAt <= now ||
      row.clientId !== clientId ||
      row.redirectUri !== redirectUri ||
      !(await pkceMatches(verifier, row.codeChallenge))
    ) {
      return oauthError(
        c,
        "invalid_grant",
        "That code is unknown, used, expired or doesn't match.",
      );
    }
    const [member] = await db
      .select()
      .from(members)
      .where(and(eq(members.id, row.memberId), eq(members.teamId, row.teamId)));
    const [client] = await db.select().from(oauthClients).where(eq(oauthClients.id, clientId));
    if (!member || !client || !mayUseConnector(member, now)) {
      return oauthError(c, "invalid_grant", "That approval can't be used any more.");
    }
    const scopes = row.scopes.filter((s): s is ConnectorScope => s === "read" || s === "write");
    const grant = {
      id: ulid(now),
      teamId: row.teamId,
      memberId: row.memberId,
      clientId,
      clientName: client.name,
      scopes,
      lastUsedAt: null,
      revokedAt: null,
      createdAt: now,
    };
    const tokens = await issueTokens(grant.id, scopes, now);
    await db.batch([
      // Approving the same app again replaces the old approval, so the list doesn't fill with copies.
      db
        .update(connectorGrants)
        .set({ revokedAt: now })
        .where(
          and(
            eq(connectorGrants.memberId, row.memberId),
            eq(connectorGrants.clientId, clientId),
            isNull(connectorGrants.revokedAt),
          ),
        ),
      db.insert(connectorGrants).values(grant),
      db.insert(connectorTokens).values(tokens.rows),
      connectorAudit(db, grant, "connector.approved", now),
    ]);
    return c.json(tokens.body);
  }

  if (form.grant_type === "refresh_token") {
    const token = form.refresh_token;
    if (!token) return oauthError(c, "invalid_request", "refresh_token is needed.");
    const [row] = await db
      .select({ token: connectorTokens, grant: connectorGrants, member: members })
      .from(connectorTokens)
      .innerJoin(connectorGrants, eq(connectorTokens.grantId, connectorGrants.id))
      .innerJoin(members, eq(connectorGrants.memberId, members.id))
      .where(
        and(
          eq(connectorTokens.tokenHash, await sha256Hex(token)),
          eq(connectorTokens.kind, "refresh"),
        ),
      );
    if (!row || row.grant.revokedAt !== null) {
      return oauthError(c, "invalid_grant", "That refresh token is unknown or revoked.");
    }
    if (form.client_id !== undefined && form.client_id !== row.grant.clientId) {
      return oauthError(c, "invalid_grant", "That refresh token belongs to another app.");
    }
    if (row.token.usedAt !== null) {
      // Used twice: someone else may have it. End the approval; the member can approve again.
      await db.batch([
        db
          .update(connectorGrants)
          .set({ revokedAt: now })
          .where(eq(connectorGrants.id, row.grant.id)),
        connectorAudit(db, row.grant, "connector.reused_token", now, null),
      ]);
      return oauthError(c, "invalid_grant", "That refresh token was used already.");
    }
    const idle = (row.grant.lastUsedAt ?? row.grant.createdAt) + GRANT_IDLE_MS <= now;
    if (row.token.expiresAt <= now || idle || !mayUseConnector(row.member, now)) {
      return oauthError(c, "invalid_grant", "That approval has run out. Connect TishU again.");
    }
    let scopes = row.grant.scopes.filter((s): s is ConnectorScope => s === "read" || s === "write");
    if (form.scope !== undefined) {
      const asked = parseScopes(form.scope);
      // A refresh may narrow the scopes, never widen them (RFC 6749 §6).
      if (!asked || asked.some((s) => !scopes.includes(s))) {
        return oauthError(c, "invalid_scope", "A refresh can't add scopes.");
      }
      scopes = asked;
    }
    // Marked used only if nobody else got there first.
    const claimed = await db
      .update(connectorTokens)
      .set({ usedAt: now })
      .where(and(eq(connectorTokens.id, row.token.id), isNull(connectorTokens.usedAt)))
      .returning({ id: connectorTokens.id });
    if (claimed.length === 0) {
      return oauthError(c, "invalid_grant", "That refresh token was used already.");
    }
    const tokens = await issueTokens(row.grant.id, scopes, now);
    await db.batch([
      db.insert(connectorTokens).values(tokens.rows),
      // A narrower scope applies to the whole approval from now on, so the new access token really is narrower.
      db
        .update(connectorGrants)
        .set({ lastUsedAt: now, scopes })
        .where(eq(connectorGrants.id, row.grant.id)),
    ]);
    return c.json(tokens.body);
  }

  return oauthError(c, "unsupported_grant_type", "Use authorization_code or refresh_token.");
});

/** RFC 7009: revoking either token ends the whole approval. Unknown tokens get 200 too. */
oauth.post("/revoke", async (c) => {
  const form = await readForm(c);
  if (!form?.token) return oauthError(c, "invalid_request", "Send the token to revoke.");
  const db = getDb(c.env);
  const now = Date.now();
  const [row] = await db
    .select({ grant: connectorGrants })
    .from(connectorTokens)
    .innerJoin(connectorGrants, eq(connectorTokens.grantId, connectorGrants.id))
    .where(eq(connectorTokens.tokenHash, await sha256Hex(form.token)));
  if (row && row.grant.revokedAt === null) {
    await db.batch([
      db
        .update(connectorGrants)
        .set({ revokedAt: now })
        .where(eq(connectorGrants.id, row.grant.id)),
      connectorAudit(db, row.grant, "connector.revoked", now),
    ]);
  }
  return c.body(null, 200);
});

// ---------------------------------------------------------------------------------------------------------------
// The consent screen's API. Signed in, from the web app: the usual session, origin and JSON checks apply.

export const consent = new Hono<AppEnv>();

type CheckedRequest = { client: Client; scopes: ConnectorScope[]; request: AuthorizeRequest };

/** The checks that must pass before the screen shows anything or sends the browser back to the app. */
async function checkRequest(c: Context<AppEnv>, request: AuthorizeRequest, now: number) {
  const client = await findClient(getDb(c.env), request.client_id, now);
  if (!client) throw apiError(400, "oauth_client");
  if (!redirectMatches(client.redirectUris, request.redirect_uri)) {
    throw apiError(400, "oauth_redirect");
  }
  if (request.resource !== undefined && request.resource !== resourceOf(c)) {
    throw apiError(400, "oauth_request");
  }
  const scopes = parseScopes(request.scope);
  if (!scopes) throw apiError(400, "oauth_request");
  return { client, scopes, request } satisfies CheckedRequest;
}

const backTo = (c: Context, request: AuthorizeRequest, params: Record<string, string>) => {
  const url = new URL(request.redirect_uri);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  if (request.state !== undefined) url.searchParams.set("state", request.state);
  // RFC 9207: says which server answered, so the app can't be tricked into mixing servers up.
  url.searchParams.set("iss", issuerOf(c));
  return url.toString();
};

consent.get("/", async (c) => {
  const parsed = authorizeRequestSchema.safeParse(c.req.query());
  if (!parsed.success) throw apiError(400, "oauth_request");
  const auth = c.var.auth;
  const { client, scopes, request } = await checkRequest(c, parsed.data, Date.now());
  const redirect = new URL(request.redirect_uri);
  return c.json<ConsentResponse>({
    client: { name: client.name, redirectHost: redirect.host, loopback: isLoopback(redirect) },
    team: auth.team.name,
    member: auth.member.name,
    scopes,
    canApprove: await allowed(auth, "use_connector"),
  });
});

consent.post("/", async (c) => {
  const body = await parseJson(c, consentDecisionSchema);
  const auth = c.var.auth;
  const now = Date.now();
  const { client, scopes, request } = await checkRequest(c, body.request, now);
  if (!body.approve) {
    // An OAuth error for the app's redirect, not one of TishU's own error codes.
    const denied: Record<string, string> = {};
    denied.error = "access_denied";
    return c.json({ redirect: backTo(c, request, denied) });
  }
  await ensure(auth, "use_connector");
  const code = randomToken();
  await getDb(c.env)
    .insert(oauthCodes)
    .values({
      id: ulid(now),
      teamId: auth.team.id,
      memberId: auth.member.id,
      clientId: client.id,
      codeHash: await sha256Hex(code),
      redirectUri: request.redirect_uri,
      codeChallenge: request.code_challenge,
      scopes,
      expiresAt: now + CODE_MS,
      createdAt: now,
    });
  return c.json({ redirect: backTo(c, request, { code }) });
});

// ---------------------------------------------------------------------------------------------------------------
// Team → Connected apps

export const connectedApps = new Hono<AppEnv>();

connectedApps.get("/", async (c) => {
  const auth = c.var.auth;
  await ensure(auth, "use_connector", undefined, 404);
  const rows = await getDb(c.env)
    .select({
      id: connectorGrants.id,
      clientName: connectorGrants.clientName,
      memberId: connectorGrants.memberId,
      memberName: members.name,
      scopes: connectorGrants.scopes,
      createdAt: connectorGrants.createdAt,
      lastUsedAt: connectorGrants.lastUsedAt,
    })
    .from(connectorGrants)
    .innerJoin(members, eq(connectorGrants.memberId, members.id))
    .where(
      and(
        eq(connectorGrants.teamId, auth.team.id),
        eq(members.teamId, auth.team.id),
        isNull(connectorGrants.revokedAt),
      ),
    )
    .orderBy(desc(connectorGrants.createdAt))
    .limit(200);
  return c.json<ConnectedAppsResponse>({
    apps: rows.map((row) => ({
      ...row,
      scopes: row.scopes.filter((s): s is ConnectorScope => s === "read" || s === "write"),
    })),
  });
});

connectedApps.post("/:id/revoke", async (c) => {
  const auth = c.var.auth;
  await ensure(auth, "use_connector", undefined, 404);
  const db = getDb(c.env);
  const now = Date.now();
  const [grant] = await db
    .select()
    .from(connectorGrants)
    .where(
      and(
        eq(connectorGrants.id, c.req.param("id")),
        eq(connectorGrants.teamId, auth.team.id),
        isNull(connectorGrants.revokedAt),
      ),
    );
  if (!grant) throw apiError(404, "not_found");
  await db.batch([
    db.update(connectorGrants).set({ revokedAt: now }).where(eq(connectorGrants.id, grant.id)),
    connectorAudit(db, grant, "connector.revoked", now, auth.member.id),
  ]);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------------------------------------------
// Cron: keep the tables small.

export async function sweepConnector(db: Db, now: number) {
  const unusedSince = now - UNUSED_CLIENT_MS;
  await db.batch([
    db.delete(oauthCodes).where(lt(oauthCodes.expiresAt, now)),
    db.delete(connectorTokens).where(
      or(
        lt(connectorTokens.expiresAt, now),
        inArray(
          connectorTokens.grantId,
          db
            .select({ id: connectorGrants.id })
            .from(connectorGrants)
            .where(sql`${connectorGrants.revokedAt} IS NOT NULL`),
        ),
      ),
    ),
    // Registered apps nobody approved within a week. Approved ones stay, so their grants keep a name.
    db
      .delete(oauthClients)
      .where(
        and(
          lt(oauthClients.createdAt, unusedSince),
          sql`NOT EXISTS (SELECT 1 FROM ${connectorGrants} WHERE ${connectorGrants.clientId} = ${oauthClients.id})`,
          sql`NOT EXISTS (SELECT 1 FROM ${oauthCodes} WHERE ${oauthCodes.clientId} = ${oauthClients.id})`,
        ),
      ),
  ]);
}
