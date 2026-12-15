import {
  emailCodeStartRequestSchema,
  emailCodeVerifyRequestSchema,
  type EmailCodeVerifyResponse,
  type SignInOptionsResponse,
} from "@tishu/shared";
import { Hono } from "hono";
import { startEmailCode, verifyEmailCode } from "../auth/email-code";
import { finishSignIn } from "../auth/finish";
import { googleConfig, safeReturnTo } from "../auth/google";
import { microsoftConfig } from "../auth/microsoft";
import { signInWithIdentity } from "../auth/signin";
import { getDb } from "../db/client";
import { mailerFor } from "../email/send";
import { deviceLabel } from "../lib/device-label";
import { apiError, parseJson } from "../lib/http";
import { log } from "../lib/log";
import { runtimeFor } from "../notify";
import type { AppEnv } from "../types";

/** Step 5.03: `/api/auth/options` and the email code, `/api/auth/email/*`. None of it needs a session. */
export const signIn = new Hono<AppEnv>();

signIn.get("/options", (c) =>
  c.json<SignInOptionsResponse>({
    google: googleConfig(c.env) !== null,
    microsoft: microsoftConfig(c.env) !== null,
    email: mailerFor(c.env) !== null,
  }),
);

const ipOf = (c: { req: { header: (name: string) => string | undefined } }) =>
  c.req.header("cf-connecting-ip") ?? "unknown";

signIn.post("/email/start", async (c) => {
  const body = await parseJson(c, emailCodeStartRequestSchema);
  const mailer = mailerFor(c.env);
  if (!mailer) throw apiError(503, "email_sign_in_off");
  const result = await startEmailCode(getDb(c.env), mailer, body.email, ipOf(c), Date.now());
  if (result === "limited") throw apiError(429, "too_many");
  log.info("Sign-in code asked for");
  // The same answer for every address: whether it has an account is never said here.
  return c.json({ ok: true });
});

signIn.post("/email/verify", async (c) => {
  const body = await parseJson(c, emailCodeVerifyRequestSchema);
  if (!mailerFor(c.env)) throw apiError(503, "email_sign_in_off");
  const db = getDb(c.env);
  const now = Date.now();
  const result = await verifyEmailCode(db, body.email, body.code, ipOf(c), now);
  if (result === "limited") throw apiError(429, "too_many");
  if (result === "wrong") {
    log.info("Sign-in code refused");
    throw apiError(400, "wrong_code");
  }

  const signedIn = await signInWithIdentity(
    runtimeFor(c),
    {
      provider: "email",
      // The address is the whole identity: whoever proves it holds it.
      subject: body.email,
      email: body.email,
      name: body.email.split("@")[0] || body.email,
      avatarUrl: null,
    },
    now,
    deviceLabel(c.req.header("user-agent")),
  );
  const next = await finishSignIn(c, db, signedIn, now, safeReturnTo(body.returnTo));
  return c.json<EmailCodeVerifyResponse>({ next });
});
