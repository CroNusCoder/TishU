import { z } from "zod";
import { roleSchema } from "./members";
import { teamSettingsSchema } from "./permissions";
import { streakSchema, teamRhythmSchema } from "./rhythm";
import { signInProviderSchema } from "./sign-in";

export const teamResponseSchema = z.object({
  name: z.string(),
  settings: teamSettingsSchema,
  /** Step 3.05: the working week and whether streaks show. */
  rhythm: teamRhythmSchema,
  /** Step 5.03: the ways members may sign in to this team. */
  signInMethods: z.array(signInProviderSchema),
  youId: z.string(),
  members: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      role: roleSchema,
      isOwner: z.boolean(),
      joined: z.boolean(),
      notificationsOn: z.boolean(),
      /** Step 3.05: shown only from 2 days up, and null when streaks are off or the person isn't counted. */
      streak: streakSchema.nullable(),
    }),
  ),
});
export type TeamResponse = z.infer<typeof teamResponseSchema>;

export const teamHealthResponseSchema = z.object({
  lastCronAt: z.number().nullable(),
  stale: z.boolean(),
});
export type TeamHealthResponse = z.infer<typeof teamHealthResponseSchema>;

export const updateSettingsRequestSchema = teamSettingsSchema
  .partial()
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

/** One of the signed-in person's devices: a session, opened by signing in with Google on it (step 1.07). */
export const deviceSchema = z.object({
  id: z.string(),
  /** From the browser's User-Agent, such as "Chrome on Android". Null when it couldn't tell. */
  label: z.string().nullable(),
  lastSeenAt: z.number(),
  createdAt: z.number(),
  teamName: z.string(),
  /** The device this request came from. */
  current: z.boolean(),
});
export type Device = z.infer<typeof deviceSchema>;

export const devicesResponseSchema = z.object({ devices: z.array(deviceSchema) });
export type DevicesResponse = z.infer<typeof devicesResponseSchema>;

export const signOutOthersResponseSchema = z.object({ ok: z.literal(true), signedOut: z.number() });
