import { describe, expect, it } from "vitest";
import { cleanCode, parseAllowed, providerList, safeReturnTo, startUrl } from "./sign-in";

describe("sign-in helpers", () => {
  it("keeps returnTo inside the app", () => {
    expect(safeReturnTo("/tasks?view=mine")).toBe("/tasks?view=mine");
    expect(safeReturnTo("//evil.example")).toBeUndefined();
    expect(safeReturnTo("https://evil.example")).toBeUndefined();
    expect(startUrl("microsoft", "/tasks")).toBe("/api/auth/microsoft/start?returnTo=%2Ftasks");
    expect(startUrl("google", "//evil.example")).toBe("/api/auth/google/start");
  });

  it("reads the allowed ways from the redirect, dropping anything unknown", () => {
    expect(parseAllowed("email,google,passkey")).toEqual(["google", "email"]);
    expect(parseAllowed(undefined)).toEqual([]);
  });

  it("names the ways in plain words", () => {
    expect(providerList(["google"])).toBe("Google");
    expect(providerList(["google", "email"])).toBe("Google or Email code");
    expect(providerList(["google", "microsoft", "email"])).toBe("Google, Microsoft or Email code");
  });

  it("keeps only six digits of a pasted code", () => {
    expect(cleanCode("Code: 123 456")).toBe("123456");
    expect(cleanCode("12345678")).toBe("123456");
  });
});
