import { createHash, randomBytes } from "node:crypto";
import {
  Client as ClientV2,
  StreamableHTTPClientTransport as TransportV2,
} from "@modelcontextprotocol/client";
import { Client as ClientV1 } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport as TransportV1 } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expect, type APIRequestContext, test } from "@playwright/test";

// Step 3.01: the official TypeScript clients talk to /mcp, so a change that breaks real clients fails CI. v1 speaks the
// older protocol (initialize); v2 speaks 2026-07-28 (server/discover). Both use a token from the real OAuth flow.
const BASE = "http://localhost:5173";
const ORIGIN = { origin: BASE };
const REDIRECT = "http://127.0.0.1:9/callback";

/** Register, approve as the signed-in owner, and swap the code: the steps Claude takes, without a browser. */
async function connectorToken(request: APIRequestContext) {
  const registered = await request.post("/api/oauth/register", {
    data: { client_name: "SDK check", redirect_uris: [REDIRECT] },
  });
  const { client_id: clientId } = (await registered.json()) as { client_id: string };
  const verifier = randomBytes(32).toString("base64url");
  const approved = await request.post("/api/connector/consent", {
    headers: ORIGIN,
    data: {
      approve: true,
      request: {
        response_type: "code",
        client_id: clientId,
        redirect_uri: REDIRECT,
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
        scope: "read write",
      },
    },
  });
  expect(approved.status()).toBe(200);
  const { redirect } = (await approved.json()) as { redirect: string };
  const code = new URL(redirect).searchParams.get("code") ?? "";
  const exchanged = await request.post("/api/oauth/token", {
    form: {
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      redirect_uri: REDIRECT,
      client_id: clientId,
    },
  });
  expect(exchanged.status()).toBe(200);
  return ((await exchanged.json()) as { access_token: string }).access_token;
}

const firstText = (result: unknown) =>
  ((result as { content?: { type: string; text?: string }[] }).content ?? [])[0]?.text ?? "";

test("the v1 TypeScript client connects, lists tools and calls one", async ({ request }) => {
  const token = await connectorToken(request);
  const client = new ClientV1({ name: "tishu-ci-v1", version: "1.0.0" });
  await client.connect(
    new TransportV1(new URL(`${BASE}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  const { tools } = await client.listTools();
  expect(tools.map((t) => t.name)).toEqual(
    expect.arrayContaining(["team_briefing", "create_task"]),
  );
  const result = await client.callTool({ name: "get_project_tree", arguments: {} });
  expect(result.isError).toBe(false);
  expect(firstText(result)).toContain("<tishu-data>");
  await client.close();
});

test("the v2 TypeScript client connects on the current protocol, lists tools and calls one", async ({
  request,
}) => {
  const token = await connectorToken(request);
  const client = new ClientV2({ name: "tishu-ci-v2", version: "1.0.0" });
  await client.connect(
    new TransportV2(new URL(`${BASE}/mcp`), { authProvider: { token: async () => token } }),
  );
  const { tools } = await client.listTools();
  expect(tools.map((t) => t.name)).toEqual(
    expect.arrayContaining(["team_briefing", "create_task"]),
  );
  const result = await client.callTool({ name: "team_briefing", arguments: {} });
  expect(result.isError).toBe(false);
  expect(firstText(result)).toContain("<tishu-data>");
  await client.close();
});
