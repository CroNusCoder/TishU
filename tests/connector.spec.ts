import { createHash, randomBytes } from "node:crypto";
import { expect, type APIRequestContext, test } from "@playwright/test";
import { chooseGoogleAccount, e2eEmail, signIn } from "./helpers";

// Step 3.01: connecting Claude, as the owner sees it. The app's side is played by this test: it registers, sends the
// browser to the consent screen, catches the redirect on a loopback address and swaps the code for tokens.
const ORIGIN = { origin: "http://localhost:5173" };
const REDIRECT = "http://127.0.0.1:9/callback";
const MCP_VERSION = "2026-07-28";

const madeProjects: string[] = [];
test.afterEach(async ({ request }) => {
  for (const id of madeProjects.splice(0)) {
    const archived = await request.post(`/api/projects/${id}/archive`, {
      headers: ORIGIN,
      data: {},
    });
    expect(archived.ok()).toBe(true);
  }
});

const b64url = (bytes: Buffer) => bytes.toString("base64url");

async function authorizeUrl(request: APIRequestContext) {
  const registered = await request.post("/api/oauth/register", {
    data: { client_name: "E2E Claude", redirect_uris: [REDIRECT] },
  });
  expect(registered.status()).toBe(201);
  const { client_id: clientId } = (await registered.json()) as { client_id: string };
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "e2e-state",
    scope: "read write",
  });
  return { url: `/oauth/authorize?${query}`, clientId, verifier };
}

function mcp(request: APIRequestContext, token: string, method: string, params: object = {}) {
  return request.post("/mcp", {
    headers: {
      authorization: `Bearer ${token}`,
      "mcp-protocol-version": MCP_VERSION,
      "mcp-method": method,
      ...(method === "tools/call" && { "mcp-name": (params as { name: string }).name }),
    },
    data: {
      jsonrpc: "2.0",
      id: 1,
      method,
      params: { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": MCP_VERSION } },
    },
  });
}

test("an owner connects Claude, Claude adds a task, and the owner disconnects it", async ({
  page,
  request,
}) => {
  const made = await request.post("/api/projects", {
    headers: ORIGIN,
    data: { name: `Connector desk ${Date.now()}`, status: "live" },
  });
  const { id: projectId } = (await made.json()) as { id: string };
  madeProjects.push(projectId);

  const { url, clientId, verifier } = await authorizeUrl(request);
  // The app's own address: nothing listens there, so answer it here and read the code from the address.
  await page.route("http://127.0.0.1:9/**", (route) => route.fulfill({ body: "back in the app" }));

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(url);
  await expect(page.getByRole("heading", { name: "Connect E2E Claude to TishU?" })).toBeVisible();
  await expect(page.getByTestId("consent-scope")).toHaveCount(2);
  await expect(page.getByTestId("consent-redirect")).toContainText("an app on this computer");
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.screenshot({ path: `tmp/connector-consent-390-${scheme}.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.screenshot({ path: `tmp/connector-consent-1280-${scheme}.png`, fullPage: true });
  }
  await page.emulateMedia({ colorScheme: "light" });

  await page.getByRole("button", { name: "Approve" }).click();
  await page.waitForURL((u) => u.href.startsWith(REDIRECT));
  const back = new URL(page.url());
  expect(back.searchParams.get("state")).toBe("e2e-state");
  expect(back.searchParams.get("iss")).toBe("http://localhost:5173");
  const code = back.searchParams.get("code") ?? "";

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
  const { access_token: token } = (await exchanged.json()) as { access_token: string };

  const created = await mcp(request, token, "tools/call", {
    name: "create_task",
    arguments: { projectId, title: "Draft the launch checklist", checklist: ["Copy", "Screens"] },
  });
  const body = (await created.json()) as {
    result: { isError: boolean; content: { text: string }[] };
  };
  expect(body.result.isError).toBe(false);
  const link = /Link: (\S+)/.exec(body.result.content[0]?.text ?? "")?.[1] ?? "";
  expect(link).toContain("/tasks/");

  await page.goto(new URL(link).pathname);
  await expect(page.getByRole("heading", { name: "Draft the launch checklist" })).toBeVisible();
  await expect(page.getByTestId("via-claude").first()).toBeVisible();

  await page.goto("/team");
  const app = page.getByTestId("connected-app").filter({ hasText: "E2E Claude" });
  await expect(app).toHaveCount(1);
  await page.screenshot({ path: "tmp/connector-team-1280.png", fullPage: true });
  page.once("dialog", (dialog) => void dialog.accept());
  await app.getByRole("button", { name: /Disconnect E2E Claude/ }).click();
  await expect(app).toHaveCount(0);
  expect((await mcp(request, token, "ping")).status()).toBe(401);
});

test("a lead who signs in from the consent screen comes back to it, and can only cancel", async ({
  browser,
  request,
}) => {
  const created = await request.post("/api/members", {
    headers: ORIGIN,
    data: { name: `Lead ${Date.now()}`, email: e2eEmail(), role: "lead" },
  });
  const { email } = ((await created.json()) as { member: { email: string } }).member;
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  // The first sign-in shows the welcome screen; the request below comes from a later, signed-out visit.
  await signIn(page, email);
  await context.clearCookies();

  const { url } = await authorizeUrl(request);
  await page.route("http://127.0.0.1:9/**", (route) => route.fulfill({ body: "back in the app" }));
  await page.goto(url);
  await page.waitForURL((u) => u.pathname === "/signin");
  await chooseGoogleAccount(page, email);
  await expect(page.getByRole("heading", { name: "Connect E2E Claude to TishU?" })).toBeVisible();
  await expect(page.getByText("Only owners and admins can connect Claude")).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.waitForURL((u) => u.href.startsWith(REDIRECT));
  expect(new URL(page.url()).searchParams.get("error")).toBe("access_denied");
  await context.close();
});

test("the discovery documents and the MCP endpoint answer on the app's address", async ({
  request,
}) => {
  const resource = await request.get("/.well-known/oauth-protected-resource/mcp");
  expect(await resource.json()).toMatchObject({ resource: "http://localhost:5173/mcp" });
  const unauthorized = await request.post("/mcp", {
    data: { jsonrpc: "2.0", id: 1, method: "ping" },
  });
  expect(unauthorized.status()).toBe(401);
  expect(unauthorized.headers()["www-authenticate"]).toContain("resource_metadata=");
});
