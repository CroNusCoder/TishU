/**
 * Step 5.07: who may use the operator console. `OPERATOR_EMAILS` is a secret (`wrangler secret put OPERATOR_EMAILS`)
 * listing Google addresses, separated by commas or spaces. With none set the console doesn't exist: every operator
 * address is a 404 and the operator sign-in goes nowhere.
 */

export type OperatorEnv = Env & {
  OPERATOR_EMAILS?: string;
  /**
   * Request counts (optional). The `REQUEST_COUNTS` Workers Analytics Engine dataset (wrangler.jsonc) gets one data
   * point per signed-in request; reading them back needs the account id and an API token that may read Account
   * Analytics (docs/deploy-setup.md).
   */
  ANALYTICS_ACCOUNT_ID?: string;
  ANALYTICS_API_TOKEN?: string;
};

const EMAIL = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;

export function operatorEmails(env: Env): Set<string> {
  const raw = (env as OperatorEnv).OPERATOR_EMAILS ?? "";
  return new Set(
    raw
      .split(/[\s,]+/)
      .map((email) => email.trim().toLowerCase())
      .filter((email) => EMAIL.test(email)),
  );
}

/** Compared lowercased: Google's addresses aren't case-sensitive. */
export function isOperatorEmail(env: Env, email: string) {
  return operatorEmails(env).has(email.trim().toLowerCase());
}

export const operatorConsoleOn = (env: Env) => operatorEmails(env).size > 0;

/** "pr…@example.com": enough to tell operators apart in a log line without writing their address out. */
export function maskEmail(email: string) {
  const [local = "", domain = ""] = email.split("@");
  return `${local.slice(0, 2)}…@${domain}`;
}
