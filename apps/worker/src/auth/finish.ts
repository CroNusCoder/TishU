import type { Context } from "hono";
import type { Db } from "../db/client";
import { log } from "../lib/log";
import type { AppEnv } from "../types";
import { setSessionCookie } from "./sessions";
import { issueSetupGrant, setSetupCookie } from "./setup-grant";
import type { SignInResult } from "./signin";

/** Where the sign-in screen shows what happened. Only fixed words go in the address, apart from the account used. */
export const signInPage = (params: Record<string, string>) =>
  `/signin?${new URLSearchParams(params).toString()}`;

/**
 * Step 5.03: the last step of every way in, Google, Microsoft and the email code alike. Sets the session cookie, or the
 * setup grant for a verified account with no team, and says where the browser goes next.
 */
export async function finishSignIn(
  c: Context<AppEnv>,
  db: Db,
  result: SignInResult,
  now: number,
  returnTo: string | null,
): Promise<string> {
  if (result.kind === "method_not_allowed") {
    log.info("Sign-in: method not allowed");
    return signInPage({ error: "method_not_allowed", allowed: result.allowed.join(",") });
  }
  if (result.kind === "not_invited") {
    log.info("Sign-in: not invited");
    // Step 5.01: no team yet, but a verified account. The grant lets the sign-in screen offer to create a team.
    setSetupCookie(c, await issueSetupGrant(db, result.userId, now, result.methodId));
    return signInPage({ error: "not_invited", account: result.email });
  }
  setSessionCookie(c, result.session.token, result.session.expiresAt, now);
  log.info("Signed in", { joined: result.joined });
  // With nowhere asked for, the app opens on each person's start page (owners, admins and leads: the map).
  return result.joined ? "/welcome" : (returnTo ?? "/?from=start");
}
