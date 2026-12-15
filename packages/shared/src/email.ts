import { z } from "zod";

// Step 5.02: email. Invites are needed to join, so they always go; digests are each person's choice and every one
// carries a one-click unsubscribe.

export const EMAIL_KINDS = [
  "invite",
  "summary",
  "weekly_review",
  "sign_in_code",
  // Step 5.07: the operator approved a waitlist signup.
  "waitlist_approved",
  // Step 5.08: an alert to whoever runs TishU.
  "alert",
  // Step 5.12: to an applicant, who isn't a member.
  "trial_invite",
  "trial_feedback",
  "applicant_declined",
] as const;
export type EmailKind = (typeof EMAIL_KINDS)[number];

/** The kinds a person can turn off. Invites can't be: they're how someone learns they were added. */
export const DIGEST_KINDS = ["summary", "weekly_review"] as const;
export type DigestKind = (typeof DIGEST_KINDS)[number];

export const DIGEST_LABELS: Record<DigestKind, string> = {
  summary: "the daily summary",
  weekly_review: "the weekly review",
};

/** What happened to one email. Only `sent` counts toward the send limits. */
export const EMAIL_STATUSES = [
  "sent",
  "failed",
  "suppressed",
  "limited",
  "bounced",
  "complained",
] as const;
export type EmailStatus = (typeof EMAIL_STATUSES)[number];

/** The secret part of an unsubscribe link: 128 random bits, base64url. */
export const unsubscribeTokenSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{22,64}$/, "Not an unsubscribe link");

/** `GET /api/email/unsubscribe/:token`: which emails the link stops, so the page can say so before they confirm. */
export const unsubscribeInfoResponseSchema = z.object({
  kind: z.enum(DIGEST_KINDS),
  /** Already off: the page says so instead of offering the button. */
  off: z.boolean(),
});
export type UnsubscribeInfoResponse = z.infer<typeof unsubscribeInfoResponseSchema>;

export const unsubscribeResponseSchema = z.object({
  ok: z.literal(true),
  kind: z.enum(DIGEST_KINDS),
});
export type UnsubscribeResponse = z.infer<typeof unsubscribeResponseSchema>;

/** `POST /api/members/:id/invite`: the invite email again, for someone who hasn't signed in yet. */
export const resendInviteResponseSchema = z.object({ ok: z.literal(true) });
export type ResendInviteResponse = z.infer<typeof resendInviteResponseSchema>;

/** How long before the same person can be sent their invite again. */
export const INVITE_RESEND_GAP_MS = 10 * 60 * 1000;

/**
 * The webhook events TishU acts on, as Resend sends them. Other events and fields are ignored; `to` is only ever
 * hashed. Only a permanent bounce stops future emails: a full inbox or a busy server is worth another try.
 */
export const emailWebhookEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("email.bounced"),
    data: z.object({
      email_id: z.string().max(200),
      to: z.array(z.string().max(320)).max(50),
      bounce: z.object({ type: z.string().max(40) }).optional(),
    }),
  }),
  z.object({
    type: z.literal("email.complained"),
    data: z.object({
      email_id: z.string().max(200),
      to: z.array(z.string().max(320)).max(50),
    }),
  }),
]);
export type EmailWebhookEvent = z.infer<typeof emailWebhookEventSchema>;
