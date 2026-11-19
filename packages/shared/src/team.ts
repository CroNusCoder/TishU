import { z } from "zod";
import { roleSchema } from "./members";

export const teamResponseSchema = z.object({
  name: z.string(),
  /** Only for admins. */
  teamCode: z.string().nullable(),
  settings: z.object({ internsCanEditPrompts: z.boolean(), internsCanAssign: z.boolean() }),
  youId: z.string(),
  members: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      role: roleSchema,
      isOwner: z.boolean(),
      joined: z.boolean(),
      notificationsOn: z.boolean(),
    }),
  ),
});
export type TeamResponse = z.infer<typeof teamResponseSchema>;

export const teamHealthResponseSchema = z.object({
  lastCronAt: z.number().nullable(),
  stale: z.boolean(),
});
export type TeamHealthResponse = z.infer<typeof teamHealthResponseSchema>;

export const updateSettingsRequestSchema = z
  .object({
    internsCanEditPrompts: z.boolean().optional(),
    internsCanAssign: z.boolean().optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0);
export type UpdateSettingsRequest = z.infer<typeof updateSettingsRequestSchema>;

/** A team's slug from its name: lowercase letters and digits joined by dashes. */
export function slugFromName(name: string) {
  const slug = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return slug || "team";
}

/** The capitals shown before a task's number, as in KOV-42: the slug's first three letters. */
export function taskPrefixFromSlug(slug: string) {
  const letters = slug
    .replace(/[^a-z]/g, "")
    .slice(0, 3)
    .toUpperCase();
  return letters.length >= 2 ? letters : "TSK";
}

export const PAIRING_CODE_LENGTH = 6;
export const PAIRING_CODE_MINUTES = 5;

export const pairingCodeResponseSchema = z.object({ code: z.string(), expiresAt: z.number() });
export type PairingCodeResponse = z.infer<typeof pairingCodeResponseSchema>;

export const pairRequestSchema = z.object({
  code: z.string().regex(/^\d{6}$/),
  deviceName: z.string().trim().min(1).max(80).nullable().optional(),
});
export type PairRequest = z.input<typeof pairRequestSchema>;
