import { describe, expect, it } from "vitest";
import { signedOutRedirect } from "@/lib/session";

describe("signedOutRedirect", () => {
  it("sends a member whose session ended to sign-in, and back to the screen after", () => {
    expect(signedOutRedirect({ pathname: "/tasks", href: "/tasks?view=mine" })).toEqual({
      returnTo: "/tasks?view=mine",
    });
  });

  it("sends them to sign-in from home too, where signed-out visitors would see the public page", () => {
    expect(signedOutRedirect({ pathname: "/", href: "/" })).toEqual({});
  });

  it("leaves screens that work signed out alone", () => {
    for (const pathname of [
      "/signin",
      "/send",
      "/p/asha",
      "/verify/01J0000000",
      "/oauth/authorize",
      "/unsubscribe/abcdefghijklmnopqrstuv",
      "/jobs/abcdefghijklmnopqrstuv",
      "/trial",
    ]) {
      expect(signedOutRedirect({ pathname, href: pathname })).toBeNull();
    }
  });
});
