import { z } from "zod";
import { healthLevelSchema } from "./branch-health";
import { idSchema } from "./members";
import { projectStatusSchema } from "./projects";
import { taskStatusSchema } from "./tasks";

/**
 * Step 5.10: share links. A read-only view of one branch for people outside the team: its part of the map, health,
 * task titles and statuses, and progress. Nothing else ever leaves through one: no comments, check-ins, guides, files,
 * prompts or email addresses, and names only when the link says so.
 */

export const SHARE_LINK_DEFAULT_DAYS = 30;
export const SHARE_LINK_MAX_DAYS = 365;
/** Wrong passcodes in a row before a link stops taking tries for a while. */
export const SHARE_PASSCODE_MAX_TRIES = 5;
export const SHARE_PASSCODE_LOCK_MS = 15 * 60 * 1000;
/** The most tasks one view lists; the counts still cover them all. */
export const SHARE_TASK_LIMIT = 200;
/** Finished tasks stay on the shared list this long. */
export const SHARE_RECENT_DONE_DAYS = 30;
/** The header that carries a passcode, so it never sits in a URL or a log line. */
export const SHARE_PASSCODE_HEADER = "x-share-passcode";

/** 256 random bits, base64url: what a share link's address carries. */
export const shareTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const sharePasscodeSchema = z
  .string()
  .trim()
  .min(4, "Use at least 4 characters.")
  .max(32, "Use 32 characters or fewer.");

export const createShareLinkRequestSchema = z.object({
  /** The branch: this project and everything under it. */
  projectId: idSchema,
  /** A note for the team, such as who the link is for. Never shown on the shared page. */
  label: z.string().trim().max(80).default(""),
  expiresInDays: z.number().int().min(1).max(SHARE_LINK_MAX_DAYS).default(SHARE_LINK_DEFAULT_DAYS),
  passcode: sharePasscodeSchema.nullable().default(null),
  showNames: z.boolean().default(false),
});
export type CreateShareLinkRequest = z.input<typeof createShareLinkRequestSchema>;

export const shareLinkSchema = z.object({
  id: idSchema,
  projectId: idSchema,
  projectName: z.string(),
  label: z.string(),
  createdByName: z.string().nullable(),
  createdAt: z.number(),
  expiresAt: z.number(),
  hasPasscode: z.boolean(),
  showNames: z.boolean(),
  views: z.number().int().nonnegative(),
  lastViewedAt: z.number().nullable(),
  /** Whether this person may revoke it (`can("manage_share_links")`). */
  canRevoke: z.boolean(),
});
export type ShareLink = z.infer<typeof shareLinkSchema>;

export const shareLinksResponseSchema = z.object({ links: z.array(shareLinkSchema) });
export type ShareLinksResponse = z.infer<typeof shareLinksResponseSchema>;

/** Only at creation: the token is kept hashed, so the address can't be shown again. */
export const createShareLinkResponseSchema = z.object({
  link: shareLinkSchema,
  token: shareTokenSchema,
});
export type CreateShareLinkResponse = z.infer<typeof createShareLinkResponseSchema>;

export const shareLinkQuerySchema = z.object({ projectId: idSchema.optional() });

/** The path of the shared page for a token. */
export const sharePath = (token: string) => `/s/${token}`;

/** A project on the shared page. `key` is the page's own number for it: no database ids leave. */
export const sharedProjectSchema = z.object({
  key: z.number().int().nonnegative(),
  parentKey: z.number().int().nonnegative().nullable(),
  name: z.string(),
  status: projectStatusSchema,
  health: healthLevelSchema,
  open: z.number().int().nonnegative(),
  done: z.number().int().nonnegative(),
  /** The person in charge, when the link shows names. */
  leadName: z.string().nullable(),
});
export type SharedProject = z.infer<typeof sharedProjectSchema>;

export const sharedTaskSchema = z.object({
  title: z.string(),
  status: taskStatusSchema,
  projectKey: z.number().int().nonnegative(),
  /** Who it's with, when the link shows names. */
  assigneeName: z.string().nullable(),
});
export type SharedTask = z.infer<typeof sharedTaskSchema>;

export const sharedBranchResponseSchema = z.object({
  team: z.string(),
  expiresAt: z.number(),
  showNames: z.boolean(),
  /** The shared branch first, then everything under it in map order. */
  projects: z.array(sharedProjectSchema),
  /** Open tasks, then those finished in the last 30 days, up to SHARE_TASK_LIMIT. */
  tasks: z.array(sharedTaskSchema),
  /** Tasks left off the list by the limit. */
  moreTasks: z.number().int().nonnegative(),
});
export type SharedBranchResponse = z.infer<typeof sharedBranchResponseSchema>;
