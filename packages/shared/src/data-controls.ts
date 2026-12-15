import { z } from "zod";

/**
 * Step 5.06: people's control over their data. An owner can export the whole team or delete it, and remove a former
 * member's personal details; anyone can download what they wrote and what is recorded about them.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** A finished export can be downloaded for this long, then it is deleted. */
export const EXPORT_KEEP_DAYS = 7;
export const EXPORT_KEEP_MS = EXPORT_KEEP_DAYS * DAY_MS;

/** A team being deleted can be brought back for this long; then every row and file is removed. */
export const TEAM_DELETION_GRACE_DAYS = 30;
export const TEAM_DELETION_GRACE_MS = TEAM_DELETION_GRACE_DAYS * DAY_MS;

/** The name a member is shown under once their personal details are removed. */
export const FORMER_MEMBER_NAME = "Former member";

export const DATA_EXPORT_KINDS = ["team", "personal"] as const;
export const dataExportKindSchema = z.enum(DATA_EXPORT_KINDS);
export type DataExportKind = (typeof DATA_EXPORT_KINDS)[number];

export const DATA_EXPORT_STATUSES = ["building", "ready", "failed", "expired"] as const;
export const dataExportStatusSchema = z.enum(DATA_EXPORT_STATUSES);
export type DataExportStatus = (typeof DATA_EXPORT_STATUSES)[number];

export const dataExportSchema = z.object({
  id: z.string(),
  kind: dataExportKindSchema,
  status: dataExportStatusSchema,
  /** A rough share of the work done, 0 to 100. */
  progress: z.number().int().min(0).max(100),
  /** The zip's size once it is ready. */
  bytes: z.number().int().nonnegative().nullable(),
  createdAt: z.number(),
  readyAt: z.number().nullable(),
  /** When a ready export is deleted. */
  expiresAt: z.number().nullable(),
});
export type DataExport = z.infer<typeof dataExportSchema>;

export const dataExportListSchema = z.object({ exports: z.array(dataExportSchema) });
export type DataExportList = z.infer<typeof dataExportListSchema>;

export const startExportRequestSchema = z.object({ kind: dataExportKindSchema }).strict();
export type StartExportRequest = z.infer<typeof startExportRequestSchema>;

/** A short-lived link on the files hostname. */
export const exportLinkResponseSchema = z.object({
  url: z.string().url(),
  expiresAt: z.number(),
});
export type ExportLinkResponse = z.infer<typeof exportLinkResponseSchema>;

/** Typed confirmation: the team's name, exactly as it is shown. */
export const deleteTeamRequestSchema = z.object({ confirm: z.string().min(1).max(200) }).strict();
export type DeleteTeamRequest = z.infer<typeof deleteTeamRequestSchema>;

export const teamDeletionSchema = z
  .object({ requestedAt: z.number(), dueAt: z.number() })
  .nullable();
export type TeamDeletion = z.infer<typeof teamDeletionSchema>;

export const teamDeletionResponseSchema = z.object({ deletion: teamDeletionSchema });
export type TeamDeletionResponse = z.infer<typeof teamDeletionResponseSchema>;

/** Typed confirmation: the member's name, exactly as it is shown. */
export const eraseMemberRequestSchema = z.object({ confirm: z.string().min(1).max(200) }).strict();
export type EraseMemberRequest = z.infer<typeof eraseMemberRequestSchema>;

/** Same-text check for a typed confirmation: spaces at the ends and letter case don't matter. */
export const confirmationMatches = (typed: string, expected: string) =>
  typed.trim().toLocaleLowerCase() === expected.trim().toLocaleLowerCase();

export const DATA_CONTROL_ERRORS = [
  "export_in_progress",
  "export_limit",
  "export_not_ready",
  "team_deleting",
  "team_name_mismatch",
  "billing_still_active",
  "erase_needs_removal",
  "erase_name_mismatch",
  "member_erased",
] as const;

/** "What we store": a table, in plain words, generated from the real schema (step 5.06). */
export const storedTableSchema = z.object({
  group: z.string(),
  table: z.string(),
  what: z.string(),
  kept: z.string(),
  fields: z.array(z.string()),
});
export type StoredTable = z.infer<typeof storedTableSchema>;

export const whatWeStoreSchema = z.object({ tables: z.array(storedTableSchema) });
export type WhatWeStore = z.infer<typeof whatWeStoreSchema>;
