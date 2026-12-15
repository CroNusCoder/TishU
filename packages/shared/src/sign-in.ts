import { z } from "zod";
import { emailSchema } from "./members";

// Step 5.03: more ways to sign in. Every way ends in the same verified identity → user → session function, and two
// ways belong to one person only when each has proved the same email address.

export const SIGN_IN_PROVIDERS = ["google", "microsoft", "email"] as const;
export type SignInProvider = (typeof SIGN_IN_PROVIDERS)[number];
export const signInProviderSchema = z.enum(SIGN_IN_PROVIDERS);

export const SIGN_IN_PROVIDER_LABELS: Record<SignInProvider, string> = {
  google: "Google",
  microsoft: "Microsoft",
  email: "Email code",
};

/** A team's allowed ways in: at least one, each once. */
export const teamSignInMethodsSchema = z
  .array(signInProviderSchema)
  .min(1)
  .max(SIGN_IN_PROVIDERS.length)
  .refine((list) => new Set(list).size === list.length, "Each way once");

export const DEFAULT_TEAM_SIGN_IN: SignInProvider[] = [...SIGN_IN_PROVIDERS];

/** `GET /api/auth/options`: the ways this deployment can offer right now. The sign-in screen shows only these. */
export const signInOptionsResponseSchema = z.object({
  google: z.boolean(),
  microsoft: z.boolean(),
  email: z.boolean(),
});
export type SignInOptionsResponse = z.infer<typeof signInOptionsResponseSchema>;

export const EMAIL_CODE_LENGTH = 6;
export const EMAIL_CODE_TTL_MS = 10 * 60 * 1000;
export const EMAIL_CODE_MAX_ATTEMPTS = 5;

/** `POST /api/auth/email/start`. The answer is the same whether or not the address is known. */
export const emailCodeStartRequestSchema = z
  .object({ email: emailSchema, returnTo: z.string().max(512).nullish() })
  .strict();
export type EmailCodeStartRequest = z.input<typeof emailCodeStartRequestSchema>;

export const emailCodeVerifyRequestSchema = z
  .object({
    email: emailSchema,
    code: z.string().regex(/^\d{6}$/, "Six digits"),
    returnTo: z.string().max(512).nullish(),
  })
  .strict();
export type EmailCodeVerifyRequest = z.input<typeof emailCodeVerifyRequestSchema>;

/** Where the sign-in screen goes next: into the app, or back to itself with what happened. */
export const emailCodeVerifyResponseSchema = z.object({ next: z.string() });
export type EmailCodeVerifyResponse = z.infer<typeof emailCodeVerifyResponseSchema>;

/** `GET /api/me/sign-in-methods`: the ways into this account. */
export const signInMethodsResponseSchema = z.object({
  methods: z.array(
    z.object({
      id: z.string(),
      provider: signInProviderSchema,
      /** The address this way proved, last time it was used. */
      email: z.string(),
      createdAt: z.number(),
      lastUsedAt: z.number().nullable(),
      /** The way this device signed in. It can't be removed from here. */
      current: z.boolean(),
    }),
  ),
});
export type SignInMethodsResponse = z.infer<typeof signInMethodsResponseSchema>;

/** `PATCH /api/team/sign-in`. */
export const updateTeamSignInRequestSchema = z
  .object({ methods: teamSignInMethodsSchema })
  .strict();
export type UpdateTeamSignInRequest = z.infer<typeof updateTeamSignInRequestSchema>;
