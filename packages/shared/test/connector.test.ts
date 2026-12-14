import { describe, expect, it } from "vitest";
import { authorizeRequestSchema, parseScopes } from "../src";

describe("connector scopes", () => {
  it("reads read and write in any order, ignores offline_access, and defaults to both", () => {
    expect(parseScopes("write read")).toEqual(["read", "write"]);
    expect(parseScopes("read offline_access")).toEqual(["read"]);
    expect(parseScopes(undefined)).toEqual(["read", "write"]);
    expect(parseScopes("offline_access")).toEqual(["read", "write"]);
  });

  it("refuses anything else", () => {
    expect(parseScopes("read admin")).toBeNull();
    expect(parseScopes("openid")).toBeNull();
  });
});

describe("the authorize request", () => {
  const ok = {
    response_type: "code",
    client_id: "https://claude.ai/oauth/claude-code-client-metadata",
    redirect_uri: "https://claude.ai/api/mcp/auth_callback",
    code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    code_challenge_method: "S256",
  };

  it("needs PKCE with S256", () => {
    expect(authorizeRequestSchema.safeParse(ok).success).toBe(true);
    expect(
      authorizeRequestSchema.safeParse({ ...ok, code_challenge_method: "plain" }).success,
    ).toBe(false);
    const without: Partial<typeof ok> = { ...ok };
    delete without.code_challenge;
    expect(authorizeRequestSchema.safeParse(without).success).toBe(false);
  });
});
