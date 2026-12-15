import { getTableConfig, type SQLiteTable } from "drizzle-orm/sqlite-core";
import * as schema from "../db/schema";

/**
 * Step 5.06: every table that holds a team's data, and how each one goes into an export and comes out on deletion.
 * A test reads the schema and fails if a table with a `team_id` column is missing here, so a new table can't be
 * forgotten.
 */
export type TeamTable = {
  table: SQLiteTable;
  /** Columns never put in an export: hashes of secrets, push endpoints, internal build state. */
  omit?: string[];
  /**
   * Which rows a team export takes, besides `team_id`. "all" (the default); "none" for drafts and inboxes that are
   * private to one member, which still appear, empty, so the export lists every table; or a SQL condition.
   */
  team?: "all" | "none" | string;
  /** Columns that name the member in a personal export: rows where any equals them. Empty: none of the table. */
  personal: string[];
};

export const TEAM_TABLES: TeamTable[] = [
  { table: schema.members, personal: ["id"] },
  {
    table: schema.sessions,
    omit: ["token_hash", "user_id", "sign_in_method_id"],
    personal: ["member_id"],
  },
  { table: schema.projects, personal: ["owner_member_id"] },
  { table: schema.projectAccess, personal: ["member_id"] },
  { table: schema.prompts, personal: [] },
  { table: schema.promptVersions, personal: ["author_id"] },
  // Someone's own words for a prompt's blanks, kept for them alone.
  { table: schema.promptAnswers, team: "none", personal: ["member_id"] },
  { table: schema.guides, personal: ["updated_by"] },
  { table: schema.guideVersions, personal: ["updated_by"] },
  { table: schema.tasks, personal: ["created_by", "assignee_id", "reviewer_id"] },
  { table: schema.checklistItems, personal: [] },
  { table: schema.comments, personal: ["author_id"] },
  { table: schema.mentions, personal: ["member_id"] },
  { table: schema.attachments, omit: ["r2_key"], personal: ["uploaded_by"] },
  { table: schema.templates, personal: ["created_by"] },
  { table: schema.checkins, personal: ["member_id", "resolved_by"] },
  // Each person's own inbox.
  { table: schema.notifications, team: "none", personal: ["member_id"] },
  {
    table: schema.pushSubscriptions,
    omit: ["endpoint", "p256dh", "auth", "expo_token", "session_id"],
    personal: ["member_id"],
  },
  { table: schema.reminders, personal: ["member_id"] },
  { table: schema.unavailableDays, personal: ["member_id", "created_by"] },
  { table: schema.auditLog, personal: ["actor_id", "target_id"] },
  { table: schema.taskGuides, personal: [] },
  { table: schema.skills, personal: ["created_by"] },
  { table: schema.taskSkills, personal: [] },
  { table: schema.certificates, personal: ["member_id", "issued_by"] },
  { table: schema.submissions, personal: ["member_id"] },
  { table: schema.reviews, personal: ["reviewer_id"] },
  { table: schema.shippedReactions, personal: ["member_id"] },
  {
    table: schema.oauthCodes,
    omit: ["code_hash", "code_challenge", "redirect_uri"],
    personal: ["member_id"],
  },
  { table: schema.connectorGrants, personal: ["member_id"] },
  { table: schema.weeklyReviews, personal: ["published_by"] },
  { table: schema.goals, personal: ["owner_member_id", "created_by"] },
  { table: schema.goalProjects, personal: [] },
  { table: schema.decisions, personal: ["created_by"] },
  { table: schema.mapSnapshots, personal: [] },
  // Private drafts (step 3.09): their owner's until they become a task.
  { table: schema.captures, team: "none", personal: ["member_id"] },
  { table: schema.captureFiles, team: "none", omit: ["r2_key"], personal: ["member_id"] },
  // A saved view is private unless its owner shared it.
  { table: schema.savedViews, team: "shared = 1", personal: ["member_id"] },
  // Step 5.10: the token and passcode are kept only as hashes; neither goes into an export.
  {
    table: schema.shareLinks,
    omit: ["token_hash", "passcode_salt", "passcode_hash"],
    personal: ["created_by"],
  },
  { table: schema.galleryTemplates, personal: ["submitted_by"] },
  { table: schema.openings, personal: ["created_by"] },
  // A personal export holds the application of someone who joined this way.
  { table: schema.applicants, personal: ["member_id"] },
  { table: schema.trialSubmissions, personal: ["reviewer_id"] },
  { table: schema.aiUsage, personal: ["member_id"] },
  { table: schema.aiCache, personal: [] },
  { table: schema.aiPreReviews, personal: [] },
  { table: schema.taskQuestions, personal: ["member_id"] },
  { table: schema.taskQuestionGuides, personal: [] },
  { table: schema.teamUpdates, personal: ["created_by", "updated_by"] },
  { table: schema.emailLog, omit: ["to_hash", "unsub_hash"], personal: ["member_id"] },
  { table: schema.billingEvents, personal: [] },
  {
    table: schema.dataExports,
    omit: ["state", "upload_id", "lease_until"],
    personal: ["member_id"],
  },
];

export const tableName = (table: SQLiteTable) => getTableConfig(table).name;

/** Every table in the schema with a `team_id` column. */
export function schemaTeamTables(): SQLiteTable[] {
  return (Object.values(schema) as unknown[]).filter(
    (value): value is SQLiteTable =>
      isTable(value) && getTableConfig(value).columns.some((column) => column.name === "team_id"),
  );
}

function isTable(value: unknown): value is SQLiteTable {
  try {
    return getTableConfig(value as SQLiteTable).name !== undefined;
  } catch {
    return false;
  }
}

export type ColumnKind = "text" | "number" | "boolean" | "json";

/** A table's columns as they are stored, and how to turn each into JSON. */
export function exportColumns(def: TeamTable): { name: string; kind: ColumnKind }[] {
  const omit = new Set(def.omit ?? []);
  return getTableConfig(def.table)
    .columns.filter((column) => !omit.has(column.name))
    .map((column) => ({ name: column.name, kind: columnKind(column.columnType) }));
}

function columnKind(columnType: string): ColumnKind {
  if (columnType === "SQLiteBoolean") return "boolean";
  if (columnType === "SQLiteTextJson" || columnType === "SQLiteBlobJson") return "json";
  if (columnType.startsWith("SQLiteInteger") || columnType === "SQLiteReal") return "number";
  return "text";
}

/**
 * The order to delete a team's rows in: a table before every table it points at, so no foreign key without ON DELETE
 * is ever left pointing at a removed row. Self references (a project's parent) are cleared first; see `selfReferences`.
 */
export function deletionOrder(): SQLiteTable[] {
  const tables = TEAM_TABLES.map((def) => def.table);
  const names = new Map(tables.map((table) => [tableName(table), table]));
  const pointsAt = new Map<string, Set<string>>();
  for (const table of tables) {
    const name = tableName(table);
    const targets = new Set<string>();
    for (const key of getTableConfig(table).foreignKeys) {
      const target = getTableConfig(key.reference().foreignTable).name;
      if (target !== name && names.has(target)) targets.add(target);
    }
    pointsAt.set(name, targets);
  }
  // Repeatedly take the tables nothing left points at.
  const order: SQLiteTable[] = [];
  const left = new Set(names.keys());
  while (left.size > 0) {
    const free = [...left].filter(
      (name) => ![...left].some((other) => pointsAt.get(other)?.has(name)),
    );
    if (free.length === 0) throw new Error("Foreign keys form a loop between team tables");
    for (const name of free.sort()) {
      left.delete(name);
      const table = names.get(name);
      if (table) order.push(table);
    }
  }
  return order;
}

/** Columns that point at another row of the same table, nulled before that table's rows are deleted. */
export function selfReferences(table: SQLiteTable): string[] {
  const config = getTableConfig(table);
  return config.foreignKeys
    .filter((key) => getTableConfig(key.reference().foreignTable).name === config.name)
    .flatMap((key) => key.reference().columns.map((column) => column.name));
}
