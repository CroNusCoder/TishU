import { exports } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ulid } from "ulid";
import {
  auditLog,
  connectorGrants,
  connectorTokens,
  members,
  tasks,
  weeklyReviews,
} from "../src/db/schema";
import { as, call, db, errorBody, makeTeam, randomIp } from "./helpers";

/**
 * Step 3.01: the Claude connector. TishU is the OAuth server for its own /mcp endpoint, and every tool calls the app's
 * API in-process as the member who approved it, so the API's own checks apply.
 */

const ORIGIN = "https://tishu.test";
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const MODERN = "2026-07-28";

const b64url = (bytes: Uint8Array) => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

async function pkce() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: b64url(new Uint8Array(digest)) };
}

/** Token and revoke requests are form-encoded (RFC 6749); the call() helper only sends JSON. */
const rawPost = (path: string, body: string, type = "application/x-www-form-urlencoded") =>
  exports.default.fetch(`${ORIGIN}${path}`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": type, "cf-connecting-ip": randomIp() },
    body,
  });
const fetchForm = (path: string, fields: Record<string, string>) =>
  rawPost(path, new URLSearchParams(fields).toString());

async function register(redirectUris = [REDIRECT], name = "Claude") {
  const res = await call("/api/oauth/register", {
    body: {
      client_name: name,
      redirect_uris: redirectUris,
      token_endpoint_auth_method: "client_secret_post",
    },
  });
  return { res, body: (await res.json()) as Record<string, unknown> };
}

type Request = {
  response_type: "code";
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  code_challenge_method: "S256";
  state?: string;
  scope?: string;
};

async function newRequest(clientId: string, scope = "read write") {
  const { verifier, challenge } = await pkce();
  const request: Request = {
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "state-123",
    scope,
  };
  return { request, verifier };
}

/** Approves on the consent screen as the member and returns the code in the redirect. */
async function approve(memberId: string, request: Request) {
  const res = await as(memberId, "/api/connector/consent", {
    body: { request, approve: true },
    headers: { origin: ORIGIN },
  });
  expect(res.status).toBe(200);
  const { redirect } = (await res.json()) as { redirect: string };
  const url = new URL(redirect);
  return { code: url.searchParams.get("code") ?? "", url };
}

type Tokens = { access_token: string; refresh_token: string; scope: string };

/** The whole flow: register, approve, exchange. */
async function connect(memberId: string, scope = "read write") {
  const { body } = await register();
  const clientId = String(body.client_id);
  const { request, verifier } = await newRequest(clientId, scope);
  const { code } = await approve(memberId, request);
  const res = await fetchForm("/api/oauth/token", {
    grant_type: "authorization_code",
    code,
    code_verifier: verifier,
    redirect_uri: REDIRECT,
    client_id: clientId,
  });
  expect(res.status).toBe(200);
  return { clientId, tokens: (await res.json()) as Tokens };
}

let nextId = 1;
function mcp(
  token: string | null,
  method: string,
  params: Record<string, unknown> = {},
  {
    era = "modern",
    headers = {},
  }: { era?: "modern" | "legacy"; headers?: Record<string, string> } = {},
) {
  const id = nextId++;
  const modern = era === "modern";
  const body = {
    jsonrpc: "2.0",
    id,
    method,
    params: modern
      ? { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": MODERN } }
      : params,
  };
  return call("/mcp", {
    body,
    headers: {
      ...(token && { authorization: `Bearer ${token}` }),
      ...(modern && {
        "mcp-protocol-version": MODERN,
        "mcp-method": method,
        ...(method === "tools/call" && { "mcp-name": String(params.name) }),
      }),
      ...headers,
    },
  });
}

type ToolReply = { result: { content: { text: string }[]; isError: boolean } };
async function tool(token: string, name: string, args: Record<string, unknown> = {}) {
  const res = await mcp(token, "tools/call", { name, arguments: args });
  expect(res.status).toBe(200);
  const body = (await res.json()) as ToolReply;
  return { text: body.result.content[0]?.text ?? "", isError: body.result.isError };
}

describe("discovery", () => {
  it("publishes where to sign in and what the resource is", async () => {
    const resource = await call("/.well-known/oauth-protected-resource/mcp");
    expect(resource.status).toBe(200);
    expect(await resource.json()).toMatchObject({
      resource: `${ORIGIN}/mcp`,
      authorization_servers: [ORIGIN],
    });
    const server = await call("/.well-known/oauth-authorization-server");
    expect(await server.json()).toMatchObject({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/oauth/authorize`,
      token_endpoint: `${ORIGIN}/api/oauth/token`,
      registration_endpoint: `${ORIGIN}/api/oauth/register`,
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      client_id_metadata_document_supported: true,
    });
  });

  it("answers /mcp without a token with where to find the metadata", async () => {
    const res = await mcp(null, "tools/list");
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(
      `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`,
    );
    const bad = await mcp("x".repeat(43), "tools/list");
    expect(bad.status).toBe(401);
    expect(bad.headers.get("www-authenticate")).toContain('error="invalid_token"');
  });
});

describe("registration", () => {
  it("registers a public client, whatever auth method was asked for", async () => {
    const { res, body } = await register();
    expect(res.status).toBe(201);
    expect(body).toMatchObject({ token_endpoint_auth_method: "none", redirect_uris: [REDIRECT] });
    expect(body).not.toHaveProperty("client_secret");
  });

  it("refuses plain http redirects except to this computer", async () => {
    expect((await register(["http://evil.example/cb"])).res.status).toBe(400);
    expect((await register(["javascript:alert(1)"])).res.status).toBe(400);
    expect((await register(["http://127.0.0.1:3333/cb"])).res.status).toBe(201);
  });

  it("takes a client metadata document instead, and checks it names itself", async () => {
    const clientId = `https://app.example/${crypto.randomUUID()}.json`;
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url !== clientId) throw new Error(`unexpected fetch ${url}`);
      return Response.json({
        client_id: clientId,
        client_name: "Doc app",
        redirect_uris: [REDIRECT],
      });
    });
    try {
      const team = await makeTeam();
      const { request } = await newRequest(clientId);
      const res = await as(team.adminId, `/api/connector/consent?${new URLSearchParams(request)}`);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        client: { name: "Doc app", redirectHost: "claude.ai" },
      });
    } finally {
      spy.mockRestore();
    }
  });
});

describe("consent", () => {
  it("shows the app, the team and whether this person may approve", async () => {
    const team = await makeTeam();
    const { body } = await register();
    const { request } = await newRequest(String(body.client_id));
    const query = new URLSearchParams(request).toString();
    const owner = await as(team.adminId, `/api/connector/consent?${query}`);
    expect(await owner.json()).toEqual({
      client: { name: "Claude", redirectHost: "claude.ai", loopback: false },
      team: "Team",
      member: "Admin",
      scopes: ["read", "write"],
      canApprove: true,
    });
    const lead = await as(team.memberId, `/api/connector/consent?${query}`);
    expect(await lead.json()).toMatchObject({ canApprove: false });
  });

  it("refuses an unknown app or a redirect it didn't register", async () => {
    const team = await makeTeam();
    const unknown = await newRequest("01HZZZZZZZZZZZZZZZZZZZZZZZ");
    const res = await as(
      team.adminId,
      `/api/connector/consent?${new URLSearchParams(unknown.request)}`,
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual(errorBody("oauth_client"));

    const { body } = await register();
    const { request } = await newRequest(String(body.client_id));
    const moved = { ...request, redirect_uri: "https://evil.example/cb" };
    const res2 = await as(team.adminId, `/api/connector/consent?${new URLSearchParams(moved)}`);
    expect(await res2.json()).toEqual(errorBody("oauth_redirect"));
  });

  it("only owners and admins can approve", async () => {
    const team = await makeTeam();
    const { body } = await register();
    for (const memberId of [team.memberId, team.internId]) {
      const { request } = await newRequest(String(body.client_id));
      const res = await as(memberId, "/api/connector/consent", {
        body: { request, approve: true },
        headers: { origin: ORIGIN },
      });
      expect(res.status).toBe(403);
    }
  });

  it("sends a denial back with the state and who answered", async () => {
    const team = await makeTeam();
    const { body } = await register();
    const { request } = await newRequest(String(body.client_id));
    const res = await as(team.memberId, "/api/connector/consent", {
      body: { request, approve: false },
      headers: { origin: ORIGIN },
    });
    const url = new URL(((await res.json()) as { redirect: string }).redirect);
    expect(`${url.origin}${url.pathname}`).toBe(REDIRECT);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      error: "access_denied",
      state: "state-123",
      iss: ORIGIN,
    });
  });

  it("needs a signed-in session from the app's own page", async () => {
    const res = await call("/api/connector/consent", {
      body: { request: {}, approve: true },
      headers: { origin: ORIGIN },
    });
    expect(res.status).toBe(401);
  });
});

describe("tokens", () => {
  it("a code works once, with its verifier and redirect", async () => {
    const team = await makeTeam();
    const { body } = await register();
    const clientId = String(body.client_id);
    const { request, verifier } = await newRequest(clientId);
    const { code } = await approve(team.adminId, request);
    const exchange = (fields: Record<string, string>) =>
      fetchForm("/api/oauth/token", {
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        redirect_uri: REDIRECT,
        client_id: clientId,
        ...fields,
      });
    // A wrong verifier spends the code, so a stolen code can't be tried twice.
    const wrong = await exchange({ code_verifier: (await pkce()).verifier });
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toMatchObject({ error: "invalid_grant" });
    expect((await exchange({})).status).toBe(400);
  });

  it("refuses a code sent to another redirect or for another app", async () => {
    const team = await makeTeam();
    const { body } = await register([REDIRECT, "https://claude.ai/other"]);
    const clientId = String(body.client_id);
    const first = await newRequest(clientId);
    const { code } = await approve(team.adminId, first.request);
    const res = await fetchForm("/api/oauth/token", {
      grant_type: "authorization_code",
      code,
      code_verifier: first.verifier,
      redirect_uri: "https://claude.ai/other",
      client_id: clientId,
    });
    expect(res.status).toBe(400);
  });

  it("only takes form posts, and no parameter twice", async () => {
    const json = await rawPost(
      "/api/oauth/token",
      JSON.stringify({ grant_type: "x" }),
      "application/json",
    );
    expect(json.status).toBe(400);
    const twice = await rawPost(
      "/api/oauth/token",
      "grant_type=refresh_token&grant_type=refresh_token",
    );
    expect(await twice.json()).toMatchObject({ error: "invalid_request" });
  });

  it("rotates refresh tokens, and a reused one ends the approval", async () => {
    const team = await makeTeam();
    const { clientId, tokens } = await connect(team.adminId);
    const refresh = (token: string) =>
      fetchForm("/api/oauth/token", {
        grant_type: "refresh_token",
        refresh_token: token,
        client_id: clientId,
      });
    const next = await refresh(tokens.refresh_token);
    expect(next.status).toBe(200);
    const rotated = (await next.json()) as Tokens;
    expect(rotated.refresh_token).not.toBe(tokens.refresh_token);
    expect((await mcp(rotated.access_token, "ping")).status).toBe(200);

    const reused = await refresh(tokens.refresh_token);
    expect(reused.status).toBe(400);
    expect((await mcp(rotated.access_token, "ping")).status).toBe(401);
    expect((await refresh(rotated.refresh_token)).status).toBe(400);
    const [entry] = await db()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.teamId, team.teamId), eq(auditLog.action, "connector.reused_token")));
    expect(entry?.source).toBe("connector");
  });

  it("a refresh can narrow the scopes, never widen them", async () => {
    const team = await makeTeam();
    const { clientId, tokens } = await connect(team.adminId);
    const narrowed = await fetchForm("/api/oauth/token", {
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
      client_id: clientId,
      scope: "read",
    });
    const readOnly = (await narrowed.json()) as Tokens;
    expect(readOnly.scope).toBe("read");
    const write = await tool(readOnly.access_token, "create_task", {
      projectId: team.projectA,
      title: "No",
    });
    expect(write.isError).toBe(true);
    const widen = await fetchForm("/api/oauth/token", {
      grant_type: "refresh_token",
      refresh_token: readOnly.refresh_token,
      client_id: clientId,
      scope: "read write",
    });
    expect(await widen.json()).toMatchObject({ error: "invalid_scope" });
  });

  it("revoking a token ends the approval", async () => {
    const team = await makeTeam();
    const { tokens } = await connect(team.adminId);
    const res = await fetchForm("/api/oauth/revoke", { token: tokens.refresh_token });
    expect(res.status).toBe(200);
    expect((await mcp(tokens.access_token, "ping")).status).toBe(401);
    // Unknown tokens get the same answer.
    expect((await fetchForm("/api/oauth/revoke", { token: "nope" })).status).toBe(200);
  });

  it("an expired access token is refused", async () => {
    const team = await makeTeam();
    const { tokens } = await connect(team.adminId);
    const [grant] = await db()
      .select()
      .from(connectorGrants)
      .where(eq(connectorGrants.teamId, team.teamId));
    await db()
      .update(connectorTokens)
      .set({ expiresAt: Date.now() - 1 })
      .where(and(eq(connectorTokens.grantId, grant?.id ?? ""), eq(connectorTokens.kind, "access")));
    const res = await mcp(tokens.access_token, "ping");
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("invalid_token");
  });

  it("stops working when the person is no longer an owner or admin, or leaves", async () => {
    const team = await makeTeam();
    const second = await team.addMember("Second owner", "owner");
    const { tokens } = await connect(second);
    expect((await mcp(tokens.access_token, "ping")).status).toBe(200);
    await db().update(members).set({ role: "lead" }).where(eq(members.id, second));
    expect((await mcp(tokens.access_token, "ping")).status).toBe(401);
    await db()
      .update(members)
      .set({ role: "owner", status: "revoked" })
      .where(eq(members.id, second));
    expect((await mcp(tokens.access_token, "ping")).status).toBe(401);
  });

  it("Gate E: resetting someone's sign-in ends their approvals, even after they sign in again", async () => {
    const team = await makeTeam();
    const second = await team.addMember("Second owner", "owner");
    const { tokens } = await connect(second);
    expect((await mcp(tokens.access_token, "ping")).status).toBe(200);
    const [before] = await db().select().from(members).where(eq(members.id, second));
    const reset = await as(team.adminId, `/api/members/${second}/reset-sign-in`, { body: {} });
    expect(reset.status).toBe(200);
    // They sign in again (here: put straight back), which must not bring the old approval back.
    await db()
      .update(members)
      .set({ status: "active", userId: before?.userId ?? null })
      .where(eq(members.id, second));
    expect((await mcp(tokens.access_token, "ping")).status).toBe(401);
    const grants = await db()
      .select()
      .from(connectorGrants)
      .where(eq(connectorGrants.memberId, second));
    expect(grants.every((g) => g.revokedAt !== null)).toBe(true);
  });

  it("approving the same app again replaces the earlier approval", async () => {
    const team = await makeTeam();
    const { body } = await register();
    const clientId = String(body.client_id);
    const once = async () => {
      const { request, verifier } = await newRequest(clientId);
      const { code } = await approve(team.adminId, request);
      const res = await fetchForm("/api/oauth/token", {
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        redirect_uri: REDIRECT,
        client_id: clientId,
      });
      return (await res.json()) as Tokens;
    };
    const first = await once();
    const second = await once();
    expect((await mcp(first.access_token, "ping")).status).toBe(401);
    expect((await mcp(second.access_token, "ping")).status).toBe(200);
  });
});

describe("the MCP endpoint", () => {
  it("speaks the current protocol", async () => {
    const team = await makeTeam();
    const { tokens } = await connect(team.adminId);
    const discover = await mcp(tokens.access_token, "server/discover");
    expect(await discover.json()).toMatchObject({
      result: { resultType: "complete", supportedVersions: expect.arrayContaining([MODERN]) },
    });
    const list = await mcp(tokens.access_token, "tools/list");
    const { result } = (await list.json()) as {
      result: { tools: { name: string; inputSchema: object }[] };
    };
    expect(result.tools.map((t) => t.name)).toContain("team_briefing");
    expect(result.tools.every((t) => !("$schema" in t.inputSchema))).toBe(true);
  });

  it("checks the headers against the body", async () => {
    const team = await makeTeam();
    const { tokens } = await connect(team.adminId);
    const token = tokens.access_token;
    const method = await mcp(token, "tools/list", {}, { headers: { "mcp-method": "ping" } });
    expect(method.status).toBe(400);
    expect(await method.json()).toMatchObject({ error: { code: -32020 } });
    const name = await mcp(
      token,
      "tools/call",
      { name: "team_briefing" },
      { headers: { "mcp-name": "get_task" } },
    );
    expect(await name.json()).toMatchObject({ error: { code: -32020 } });
    const version = await mcp(
      token,
      "ping",
      {},
      { headers: { "mcp-protocol-version": "2025-11-25" } },
    );
    expect(await version.json()).toMatchObject({ error: { code: -32020 } });
    // A version nobody supports, the same in both places.
    const unknown = await call("/mcp", {
      body: {
        jsonrpc: "2.0",
        id: 1,
        method: "ping",
        params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2099-01-01" } },
      },
      headers: {
        authorization: `Bearer ${token}`,
        "mcp-protocol-version": "2099-01-01",
        "mcp-method": "ping",
      },
    });
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toMatchObject({
      error: { code: -32022, data: { requested: "2099-01-01" } },
    });
    const missing = await mcp(token, "does/not/exist");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ error: { code: -32601 } });
  });

  it("decodes a base64 Mcp-Name", async () => {
    const team = await makeTeam();
    const { tokens } = await connect(team.adminId);
    const res = await mcp(
      tokens.access_token,
      "tools/call",
      { name: "get_project_tree", arguments: {} },
      { headers: { "mcp-name": `=?base64?${btoa("get_project_tree")}?=` } },
    );
    expect(await res.json()).toMatchObject({ result: { isError: false } });
  });

  it("accepts notifications without an answer, and only POST", async () => {
    const team = await makeTeam();
    const { tokens } = await connect(team.adminId);
    const res = await call("/mcp", {
      body: { jsonrpc: "2.0", method: "notifications/initialized" },
      headers: {
        authorization: `Bearer ${tokens.access_token}`,
        "mcp-protocol-version": "2025-11-25",
      },
    });
    expect(res.status).toBe(202);
    expect(await res.text()).toBe("");
    const get = await call("/mcp", { headers: { authorization: `Bearer ${tokens.access_token}` } });
    expect(get.status).toBe(405);
    expect(get.headers.get("allow")).toBe("POST");
  });

  it("refuses web pages from other sites", async () => {
    const team = await makeTeam();
    const { tokens } = await connect(team.adminId);
    const res = await mcp(
      tokens.access_token,
      "ping",
      {},
      { headers: { origin: "https://evil.example" } },
    );
    expect(res.status).toBe(403);
  });

  it("still speaks the older protocol", async () => {
    const team = await makeTeam();
    const { tokens } = await connect(team.adminId);
    const init = await mcp(
      tokens.access_token,
      "initialize",
      { protocolVersion: "2025-06-18" },
      { era: "legacy" },
    );
    expect(init.headers.get("mcp-session-id")).toBeNull();
    expect(await init.json()).toMatchObject({
      result: { protocolVersion: "2025-06-18", serverInfo: { name: "TishU" } },
    });
    const list = await mcp(tokens.access_token, "tools/list", {}, { era: "legacy" });
    expect(await list.json()).toMatchObject({ result: { tools: expect.any(Array) } });
  });
});

describe("tools", () => {
  afterEach(() => vi.restoreAllMocks());

  it("creates a task as the person, marked via Claude and audited as the connector", async () => {
    const team = await makeTeam();
    const { tokens } = await connect(team.adminId);
    const made = await tool(tokens.access_token, "create_task", {
      projectId: team.projectA,
      title: "Write the onboarding guide",
      checklist: ["Outline", "Draft"],
      dueDay: "2030-01-15",
    });
    expect(made.isError).toBe(false);
    expect(made.text).toContain("<tishu-data>");
    const [task] = await db().select().from(tasks).where(eq(tasks.teamId, team.teamId));
    expect(task).toMatchObject({ via: "claude", createdBy: team.adminId });
    const entries = await db()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.teamId, team.teamId), eq(auditLog.targetId, task?.id ?? "")));
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.every((e) => e.source === "connector")).toBe(true);

    const added = await tool(tokens.access_token, "add_checklist_items", {
      taskId: task?.id,
      items: ["Review"],
    });
    expect(added.isError).toBe(false);
    expect(added.text).toContain("Review");
  });

  it("sees only its own team", async () => {
    const team = await makeTeam();
    const other = await makeTeam("Other");
    const { tokens } = await connect(team.adminId);
    const made = await tool(tokens.access_token, "create_task", {
      projectId: other.projectA,
      title: "Sneaky",
    });
    expect(made.isError).toBe(true);
    expect(await db().select().from(tasks).where(eq(tasks.teamId, other.teamId))).toEqual([]);
    const tree = await tool(tokens.access_token, "get_project_tree");
    expect(tree.text).toContain("Project A");
    expect(tree.text).not.toContain(other.projectA);
  });

  it("a read-only connection can't make changes", async () => {
    const team = await makeTeam();
    const { tokens } = await connect(team.adminId, "read");
    const res = await tool(tokens.access_token, "create_task", {
      projectId: team.projectA,
      title: "No",
    });
    expect(res).toMatchObject({ isError: true });
    expect(res.text).toContain("can't make changes");
    expect((await tool(tokens.access_token, "team_briefing")).isError).toBe(false);
  });

  it("explains bad arguments and unknown tools", async () => {
    const team = await makeTeam();
    const { tokens } = await connect(team.adminId);
    const bad = await tool(tokens.access_token, "create_task", { title: "" });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain("Those arguments don't fit");
    const res = await mcp(tokens.access_token, "tools/call", {
      name: "drop_tables",
      arguments: {},
    });
    expect(await res.json()).toMatchObject({ error: { code: -32602 } });
  });

  it("lists the tasks at risk this week with their reasons in plain words", async () => {
    const team = await makeTeam();
    const now = Date.now();
    await db()
      .insert(tasks)
      .values({
        id: ulid(),
        teamId: team.teamId,
        projectId: team.projectA,
        title: "Late landing page",
        createdBy: team.adminId,
        assigneeId: team.internId,
        status: "doing",
        dueAt: now - 2.5 * 86_400_000,
        createdAt: now - 6 * 86_400_000,
        updatedAt: now,
      });
    const { tokens } = await connect(team.adminId);
    const res = await tool(tokens.access_token, "list_at_risk");
    expect(res.isError).toBe(false);
    expect(res.text).toContain("1 task at risk this week");
    expect(res.text).toContain("Late landing page");
    expect(res.text).toContain("2 days past its deadline.");
  });

  it("lists people without their emails", async () => {
    const team = await makeTeam();
    await team.addMember("Has email", "member", "active", null, "secret.person@example.com");
    const { tokens } = await connect(team.adminId);
    const res = await tool(tokens.access_token, "list_members");
    expect(res.isError).toBe(false);
    expect(res.text).toContain("Has email");
    expect(res.text).not.toContain("secret.person");
  });

  it("reads the weekly review, drafts included, and says when there is none", async () => {
    const team = await makeTeam();
    const { tokens } = await connect(team.adminId);
    const none = await tool(tokens.access_token, "get_weekly_review");
    expect(none.isError).toBe(false);
    expect(none.text).toContain("There is no weekly review yet");
    const reviewId = ulid();
    await db()
      .insert(weeklyReviews)
      .values({
        id: reviewId,
        teamId: team.teamId,
        weekStart: "2026-11-30",
        compiledAt: Date.now(),
        notesMd: "Keep going",
        facts: {
          version: 1,
          approved: [{ projectId: team.projectA, memberId: team.internId, count: 2, firstTime: 1 }],
          slipped: [],
          slippedCut: false,
          red: [],
          blocked: [],
          noCheckins: [team.memberId],
        },
      });
    const res = await tool(tokens.access_token, "get_weekly_review", { week: "2026-11-30" });
    expect(res.isError).toBe(false);
    expect(res.text).toContain("still a draft");
    expect(res.text).toContain("Intern");
    expect(res.text).toContain("Keep going");
    expect(res.text).toContain(`/review/${reviewId}`);
    const missing = await tool(tokens.access_token, "get_weekly_review", { week: "2026-11-23" });
    expect(missing.text).toContain("no review for the week starting 2026-11-23");
  });

  it("pages long lists", async () => {
    const team = await makeTeam();
    const { tokens } = await connect(team.adminId);
    for (let i = 0; i < 3; i += 1) {
      await tool(tokens.access_token, "create_task", {
        projectId: team.projectA,
        title: `Task ${i}`,
      });
    }
    const first = await tool(tokens.access_token, "list_tasks", { limit: 2 });
    expect(first.text).toMatch(/pass cursor "[^"]+"/);
  });
});

describe("connected apps", () => {
  it("owners see and end the team's approvals; others get 404", async () => {
    const team = await makeTeam();
    const { tokens } = await connect(team.adminId);
    const list = await as(team.adminId, "/api/connector/apps");
    const { apps } = (await list.json()) as {
      apps: { id: string; clientName: string; memberName: string }[];
    };
    expect(apps).toMatchObject([{ clientName: "Claude", memberName: "Admin" }]);
    expect((await as(team.memberId, "/api/connector/apps")).status).toBe(404);

    const other = await makeTeam("Other");
    const foreign = await as(other.adminId, `/api/connector/apps/${apps[0]?.id}/revoke`, {
      method: "POST",
      body: {},
      headers: { origin: ORIGIN },
    });
    expect(foreign.status).toBe(404);
    expect((await mcp(tokens.access_token, "ping")).status).toBe(200);

    const revoke = await as(team.adminId, `/api/connector/apps/${apps[0]?.id}/revoke`, {
      method: "POST",
      body: {},
      headers: { origin: ORIGIN },
    });
    expect(revoke.status).toBe(200);
    expect((await mcp(tokens.access_token, "ping")).status).toBe(401);
    const after = (await (await as(team.adminId, "/api/connector/apps")).json()) as {
      apps: unknown[];
    };
    expect(after.apps).toEqual([]);
  });
});
