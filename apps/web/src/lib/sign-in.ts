import {
  emailCodeVerifyResponseSchema,
  okResponseSchema,
  queryKeys,
  SIGN_IN_PROVIDER_LABELS,
  SIGN_IN_PROVIDERS,
  type SignInProvider,
  signInMethodsResponseSchema,
  signInOptionsResponseSchema,
} from "@tishu/shared";
import { queryOptions } from "@tanstack/react-query";
import { api } from "@/lib/api";

// Step 5.03: Google, Microsoft and a code by email, and the ways into one account.

/** Which ways in this TishU has set up. Asked before sign-in, so it never needs a session. */
export const signInOptionsQuery = queryOptions({
  queryKey: queryKeys.signInOptions,
  queryFn: () => api.get(signInOptionsResponseSchema, "/api/auth/options"),
  staleTime: 5 * 60_000,
});

/** The ways into your own account, for the Team screen. */
export const signInMethodsQuery = queryOptions({
  queryKey: queryKeys.signInMethods,
  queryFn: () => api.get(signInMethodsResponseSchema, "/api/me/sign-in-methods"),
});

/** Only paths inside the app go back to the server; it checks again anyway. */
export function safeReturnTo(returnTo?: string) {
  return returnTo?.startsWith("/") && !returnTo.startsWith("//") ? returnTo : undefined;
}

/** Where a button for Google or Microsoft starts. The Worker runs the whole flow. */
export function startUrl(provider: "google" | "microsoft", returnTo?: string) {
  const path = safeReturnTo(returnTo);
  const base = `/api/auth/${provider}/start`;
  return path ? `${base}?returnTo=${encodeURIComponent(path)}` : base;
}

/** "google,microsoft" from the sign-in redirect, as the ways it names that this app knows. Anything else is dropped. */
export function parseAllowed(value?: string): SignInProvider[] {
  const named = new Set((value ?? "").split(","));
  return SIGN_IN_PROVIDERS.filter((provider) => named.has(provider));
}

/** "Google or Email code", in the order the app lists them. */
export function providerList(providers: SignInProvider[]) {
  const labels = providers.map((provider) => SIGN_IN_PROVIDER_LABELS[provider]);
  if (labels.length <= 1) return labels.join("");
  return `${labels.slice(0, -1).join(", ")} or ${labels.at(-1)}`;
}

/** Only digits, at most six: a pasted "123 456" or "Code: 123456" still works. */
export function cleanCode(value: string) {
  return value.replace(/\D/g, "").slice(0, 6);
}

export const startEmailCode = (email: string, returnTo?: string) =>
  api.post(okResponseSchema, "/api/auth/email/start", {
    email,
    ...(safeReturnTo(returnTo) && { returnTo: safeReturnTo(returnTo) }),
  });

export const verifyEmailCode = (email: string, code: string, returnTo?: string) =>
  api.post(emailCodeVerifyResponseSchema, "/api/auth/email/verify", {
    email,
    code,
    ...(safeReturnTo(returnTo) && { returnTo: safeReturnTo(returnTo) }),
  });
