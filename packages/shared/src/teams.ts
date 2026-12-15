import { z } from "zod";
import { roleSchema } from "./members";
import { isTimeZone } from "./timezone";

/**
 * Step 5.01: self-serve teams. Anyone signed in may create a team ("open"), or only people whose waitlist entry has
 * been approved ("waitlist"). The deployment sets it with `TEAM_CREATION`; anything else counts as "waitlist", so a
 * typo never opens sign-ups.
 */
export const TEAM_CREATION_MODES = ["open", "waitlist"] as const;
export type TeamCreationMode = (typeof TEAM_CREATION_MODES)[number];

export const teamCreationMode = (value: string | undefined): TeamCreationMode =>
  value === "open" ? "open" : "waitlist";

/** Teams one person may have created, counting only teams that still exist. */
export const MAX_TEAMS_CREATED_PER_USER = 5;
/** New teams one person may create in a day. */
export const TEAMS_PER_USER_PER_DAY = 3;
/** New teams from one address in a day, whoever is signed in. */
export const TEAMS_PER_IP_PER_DAY = 5;

export const TEAM_NAME_MAX = 60;

/** Slugs that would read as part of TishU itself, or clash with paths. */
export const RESERVED_SLUGS = new Set([
  "admin",
  "api",
  "app",
  "help",
  "login",
  "new",
  "operator",
  "settings",
  "signin",
  "signup",
  "status",
  "support",
  "team",
  "teams",
  "tishu",
  "www",
]);

export const teamSlugSchema = z
  .string()
  .trim()
  .min(3)
  .max(40)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Lowercase letters, digits and single dashes")
  .refine((slug) => !RESERVED_SLUGS.has(slug), "That address is reserved");

export const taskPrefixSchema = z
  .string()
  .trim()
  .regex(/^[A-Z]{2,4}$/, "2 to 4 capital letters");

export const timeZoneSchema = z.string().max(64).refine(isTimeZone, "Not a known time zone");

export const createTeamRequestSchema = z.strictObject({
  name: z.string().trim().min(1).max(TEAM_NAME_MAX),
  slug: teamSlugSchema,
  timezone: timeZoneSchema,
  taskPrefix: taskPrefixSchema,
});
export type CreateTeamRequest = z.input<typeof createTeamRequestSchema>;

export const createTeamResponseSchema = z.object({ ok: z.literal(true), teamId: z.string() });
export type CreateTeamResponse = z.infer<typeof createTeamResponseSchema>;

/** Why someone can't create a team yet. Null when they can. */
export const setupBlockSchema = z.enum([
  // Waitlist mode: their address is on the waitlist but not approved yet.
  "waitlist_pending",
  // Waitlist mode: their address isn't on the waitlist.
  "not_on_waitlist",
  // They already created as many teams as anyone may.
  "too_many_teams",
]);
export type SetupBlock = z.infer<typeof setupBlockSchema>;

/** `GET /api/setup`: what the sign-in screen shows someone who has an account but no team. */
export const setupStateResponseSchema = z.object({
  /** The Google address they signed in with. Only ever their own. */
  email: z.string(),
  name: z.string(),
  canCreate: z.boolean(),
  blocked: setupBlockSchema.nullable(),
});
export type SetupStateResponse = z.infer<typeof setupStateResponseSchema>;

/** `GET /api/teams`: the signed-in person's teams, for the switcher. */
export const myTeamsResponseSchema = z.object({
  teams: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      role: roleSchema,
      current: z.boolean(),
    }),
  ),
  canCreate: z.boolean(),
  blocked: setupBlockSchema.nullable(),
});
export type MyTeamsResponse = z.infer<typeof myTeamsResponseSchema>;

export const switchTeamRequestSchema = z.strictObject({ teamId: z.string().min(1).max(64) });
export type SwitchTeamRequest = z.infer<typeof switchTeamRequestSchema>;

export const leaveTeamResponseSchema = z.object({
  ok: z.literal(true),
  /** Whether this device is now in another of their teams, or signed out because none is left. */
  next: z.enum(["team", "signed_out"]),
});
export type LeaveTeamResponse = z.infer<typeof leaveTeamResponseSchema>;

export const transferOwnershipRequestSchema = z.strictObject({
  memberId: z.string().min(1).max(64),
});
export type TransferOwnershipRequest = z.infer<typeof transferOwnershipRequestSchema>;

export const SETUP_ITEMS = ["invite", "tree", "guide", "assign"] as const;
export type SetupItem = (typeof SETUP_ITEMS)[number];

/** What each item asks for. Where it links is the app's business, so the web and phone apps keep their own routes. */
export const SETUP_ITEM_LABELS: Record<SetupItem, string> = {
  invite: "Invite a person",
  tree: "Build your tree",
  guide: "Write a guide",
  assign: "Assign a task",
};

/** `GET /api/teams/checklist`. Null for teams made before step 5.01, and once it's dismissed. */
export const setupChecklistResponseSchema = z.object({
  checklist: z
    .object({
      items: z.array(z.object({ key: z.enum(SETUP_ITEMS), done: z.boolean() })),
    })
    .nullable(),
});
export type SetupChecklistResponse = z.infer<typeof setupChecklistResponseSchema>;

/** What a new team keeps about its sample, so the checklist can tell the sample from the team's own work. */
export const teamSetupSchema = z.object({
  projectId: z.string(),
  guideId: z.string(),
  taskId: z.string(),
  dismissedAt: z.number().nullable(),
});
export type TeamSetup = z.infer<typeof teamSetupSchema>;
