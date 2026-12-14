import { z } from "zod";
import { isIsoDay } from "./dates";
import { idSchema } from "./members";

/**
 * Step 2.11: certificates, experience letters and portfolios. A certificate is issued by an owner or admin from the
 * member's approved work; nothing about it is public until it is issued. Its public page shows only who, what and
 * when, and whether it still stands.
 */

export const CERTIFICATE_KINDS = ["certificate", "letter"] as const;
export type CertificateKind = (typeof CERTIFICATE_KINDS)[number];
export const CERTIFICATE_KIND_LABELS: Record<CertificateKind, string> = {
  certificate: "Certificate",
  letter: "Experience letter",
};

export const MAX_ROLE_TITLE = 80;
export const MAX_SUMMARY = 2000;
/** Task titles an issuer may show on one certificate. */
export const MAX_SHOWN_TASKS = 10;
/** Approved tasks offered to pick from, newest first. */
export const MAX_TASK_CANDIDATES = 50;
export const MAX_SIGNATORY = 80;
export const MAX_CERTIFICATE_TEXT = 2000;
export const MAX_LETTER_TEXT = 4000;

const daySchema = z.string().refine(isIsoDay, { message: "Use a date like 2026-12-31" });

/** 16 random bytes, base64url without padding: the 128 bits a public link carries. */
export const publicIdSchema = z.string().regex(/^[A-Za-z0-9_-]{22}$/);

/** A portfolio's address: 3 to 40 lowercase letters, digits and inner hyphens. */
export const handleSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/, {
    message: "Use 3 to 40 letters, numbers or hyphens, starting and ending with a letter or number",
  })
  .refine((h) => !h.includes("--"), { message: "Use one hyphen at a time" });

/** Words the team uses on its certificates and letters. `{name}` and the like are filled in when shown. */
export const certificateSettingsSchema = z.object({
  signatoryName: z.string().trim().max(MAX_SIGNATORY),
  signatoryTitle: z.string().trim().max(MAX_SIGNATORY),
  certificateText: z.string().trim().min(1).max(MAX_CERTIFICATE_TEXT),
  letterText: z.string().trim().min(1).max(MAX_LETTER_TEXT),
});
export type CertificateSettings = z.infer<typeof certificateSettingsSchema>;

export const CERTIFICATE_PLACEHOLDERS = ["name", "role", "team", "from", "to"] as const;
export type CertificatePlaceholder = (typeof CERTIFICATE_PLACEHOLDERS)[number];

export const DEFAULT_CERTIFICATE_SETTINGS: CertificateSettings = {
  signatoryName: "",
  signatoryTitle: "",
  certificateText:
    "This certifies that **{name}** worked with {team} as {role} from {from} to {to}, and completed the work described below.",
  letterText: [
    "To whom it may concern,",
    "",
    "{name} worked with {team} as {role} from {from} to {to}.",
    "",
    "During this time they completed the work described below. We thank them for their contribution and wish them well.",
  ].join("\n"),
};

/** Reads a team's saved words, falling back to the defaults for anything missing or no longer valid. */
export function certificateSettingsFrom(saved: unknown): CertificateSettings {
  const parsed = certificateSettingsSchema.partial().safeParse(saved);
  const values = parsed.success ? parsed.data : {};
  return { ...DEFAULT_CERTIFICATE_SETTINGS, ...stripUndefined(values) };
}

function stripUndefined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/**
 * Fills `{name}`, `{role}`, `{team}`, `{from}` and `{to}`. Other braces are left as written. The values are people's
 * own words, so markdown characters in them are escaped and can't change how the text around them is shown.
 */
export function fillCertificateText(
  template: string,
  values: Record<CertificatePlaceholder, string>,
): string {
  return template.replace(/\{(name|role|team|from|to)\}/g, (_, key: CertificatePlaceholder) =>
    escapeMarkdown(values[key]),
  );
}

const escapeMarkdown = (text: string) => text.replace(/([\\`*_[\]#<>!|~])/g, "\\$1");

/** A day as people read it on a certificate: 14 December 2026. */
export function formatCertificateDay(day: string) {
  const [y, m, d] = day.split("-").map(Number);
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
}

export const certificateFactsSchema = z.object({
  tasksApproved: z.number().int().nonnegative(),
  firstTime: z.number().int().nonnegative(),
  topSkills: z.array(z.string()),
  taskTitles: z.array(z.string()),
});
export type CertificateFacts = z.infer<typeof certificateFactsSchema>;

const dayRangeRefine = <T extends { fromDay: string; toDay: string }>(value: T) =>
  value.fromDay <= value.toDay;
const dayRangeMessage = { message: "The end date can't be before the start", path: ["toDay"] };

export const certificateFactsQuerySchema = z
  .object({ memberId: idSchema, fromDay: daySchema.optional(), toDay: daySchema.optional() })
  .refine((q) => !q.fromDay || !q.toDay || q.fromDay <= q.toDay, dayRangeMessage);

export const certificateFactsResponseSchema = z.object({
  member: z.object({ id: z.string(), name: z.string() }),
  fromDay: z.string(),
  toDay: z.string(),
  facts: certificateFactsSchema,
  candidates: z.array(z.object({ taskId: z.string(), title: z.string(), doneAt: z.number() })),
});
export type CertificateFactsResponse = z.infer<typeof certificateFactsResponseSchema>;

export const issueCertificateRequestSchema = z
  .object({
    memberId: idSchema,
    kind: z.enum(CERTIFICATE_KINDS),
    roleTitle: z.string().trim().min(1).max(MAX_ROLE_TITLE),
    fromDay: daySchema,
    toDay: daySchema,
    summaryMd: z.string().trim().max(MAX_SUMMARY),
    taskIds: z.array(idSchema).max(MAX_SHOWN_TASKS),
  })
  .strict()
  .refine(dayRangeRefine, dayRangeMessage)
  .refine((b) => new Set(b.taskIds).size === b.taskIds.length, {
    message: "Pick each task once",
    path: ["taskIds"],
  });
export type IssueCertificateRequest = z.infer<typeof issueCertificateRequestSchema>;

export const certificateSchema = z.object({
  id: z.string(),
  publicId: z.string(),
  kind: z.enum(CERTIFICATE_KINDS),
  member: z.object({ id: z.string(), name: z.string() }),
  roleTitle: z.string(),
  fromDay: z.string(),
  toDay: z.string(),
  summaryMd: z.string(),
  facts: certificateFactsSchema,
  issuedBy: z.string(),
  issuedAt: z.number(),
  /** The day it was issued, in the team's timezone (Gate C: was shown in UTC). */
  issuedDay: z.string(),
  revokedAt: z.number().nullable(),
  hiddenAt: z.number().nullable(),
});
export type Certificate = z.infer<typeof certificateSchema>;

export const certificatesResponseSchema = z.object({ certificates: z.array(certificateSchema) });
export type CertificatesResponse = z.infer<typeof certificatesResponseSchema>;

export const certificateDetailResponseSchema = z.object({
  certificate: certificateSchema,
  team: z.object({ name: z.string() }),
  settings: certificateSettingsSchema,
});
export type CertificateDetailResponse = z.infer<typeof certificateDetailResponseSchema>;

export const certificateIdResponseSchema = z.object({ id: z.string(), publicId: z.string() });

/** An issuer hides a certificate from the portfolio, or drops task titles from what it shows. */
export const updateCertificateRequestSchema = z
  .object({
    hidden: z.boolean().optional(),
    taskTitles: z.array(z.string()).max(MAX_SHOWN_TASKS).optional(),
  })
  .strict()
  .refine((b) => b.hidden !== undefined || b.taskTitles !== undefined, {
    message: "Nothing to change",
  });

export const portfolioSettingsSchema = z.object({
  on: z.boolean(),
  handle: z.string().nullable(),
  indexable: z.boolean(),
});
export type PortfolioSettings = z.infer<typeof portfolioSettingsSchema>;

export const updatePortfolioRequestSchema = z
  .object({ on: z.boolean(), handle: handleSchema, indexable: z.boolean() })
  .strict();

export const verifyResponseSchema = z.object({
  team: z.string(),
  name: z.string(),
  kind: z.enum(CERTIFICATE_KINDS),
  roleTitle: z.string(),
  fromDay: z.string(),
  toDay: z.string(),
  issuedAt: z.number(),
  issuedDay: z.string(),
  status: z.enum(["valid", "revoked"]),
});
export type VerifyResponse = z.infer<typeof verifyResponseSchema>;

export const publicPortfolioResponseSchema = z.object({
  name: z.string(),
  team: z.string(),
  indexable: z.boolean(),
  items: z.array(
    z.object({
      publicId: z.string(),
      kind: z.enum(CERTIFICATE_KINDS),
      roleTitle: z.string(),
      fromDay: z.string(),
      toDay: z.string(),
      issuedAt: z.number(),
      taskTitles: z.array(z.string()),
    }),
  ),
});
export type PublicPortfolioResponse = z.infer<typeof publicPortfolioResponseSchema>;
