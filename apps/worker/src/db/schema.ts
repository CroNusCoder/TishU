import { sql } from "drizzle-orm";
import {
  ALERT_NAMES,
  APPLICANT_STATUSES,
  EMAIL_KINDS,
  GALLERY_CATEGORIES,
  GALLERY_STATUSES,
  type GalleryStep,
  HEALTH_LEVELS,
  STATUS_LEVELS,
  type StreakAnchor,
  type TeamSetup,
} from "@tishu/shared";
import {
  type AnySQLiteColumn,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

// IDs are ULIDs. Times are UTC epoch milliseconds, shown in the team's timezone.
// Columns added to an existing table stay nullable here even where the app always fills them: making them
// NOT NULL means SQLite rebuilding the table, and rebuilding `teams` on D1 would cascade-delete every team's data.

const id = () => text("id").primaryKey();
const createdAt = () => integer("created_at").notNull();
const teamId = () =>
  text("team_id")
    .notNull()
    .references(() => teams.id, { onDelete: "cascade" });

export const teams = sqliteTable(
  "teams",
  {
    id: id(),
    name: text("name").notNull(),
    slug: text("slug"),
    /** 2–4 capitals shown before a task's number, as in KOV-42. */
    taskPrefix: text("task_prefix"),
    /** An IANA name. "Today", "this week" and schedules use it. */
    timezone: text("timezone").notNull().default("Asia/Kolkata"),
    settings: text("settings", { mode: "json" })
      .notNull()
      .$type<Record<string, unknown>>()
      .default({}),
    /** The last task number handed out. */
    taskSeq: integer("task_seq").notNull().default(0),
    changedAt: integer("changed_at").notNull(),
    /** Bytes of task files kept in R2, for the storage limit in step 5.04. Kept in step with uploads and deletes. */
    storageBytes: integer("storage_bytes").notNull().default(0),
    membersCanEditPrompts: integer("members_can_edit_prompts", { mode: "boolean" })
      .notNull()
      .default(true),
    membersCanAssign: integer("members_can_assign", { mode: "boolean" }).notNull().default(false),
    membersCanWriteGuides: integer("members_can_write_guides", { mode: "boolean" })
      .notNull()
      .default(false),
    /** Step 3.05: the weekdays people check in, Sunday = 0. Days off neither break nor extend a streak. */
    workingDays: text("working_days", { mode: "json" })
      .notNull()
      .$type<number[]>()
      .default([1, 2, 3, 4, 5]),
    /** Step 5.03: the ways members may sign in to this team. At least one. */
    signInMethods: text("sign_in_methods", { mode: "json" })
      .notNull()
      .$type<("google" | "microsoft" | "email")[]>()
      .default(["google", "microsoft", "email"]),
    /** Step 3.05: whether check-in streaks show. */
    streaksOn: integer("streaks_on", { mode: "boolean" }).notNull().default(true),
    /** Step 4.01: the team's AI switch. Off until the owner turns it on. */
    aiEnabled: integer("ai_enabled", { mode: "boolean" }).notNull().default(false),
    /**
     * Step 4.01: the team's monthly AI budget in millionths of a US dollar. Null means the deployment's default,
     * `AI_TEAM_MONTHLY_BUDGET_USD`, which is also the most a team can set.
     */
    aiMonthlyBudgetMicros: integer("ai_monthly_budget_micros"),
    /** Step 4.03: the languages the team reads, as codes. Read with `readTeamLanguages`, which mends a bad value. */
    aiLanguages: text("ai_languages", { mode: "json" })
      .notNull()
      .$type<string[]>()
      .default(["en", "hi"]),
    /** Step 4.05: people may check their own work with a pre-review before handing it in. Off by default. */
    aiPreReviewOwn: integer("ai_pre_review_own", { mode: "boolean" }).notNull().default(false),
    /** Step 5.01: the account that created the team itself, for the per-person limit. Null for teams made by the script. */
    createdBy: text("created_by").references((): AnySQLiteColumn => users.id, {
      onDelete: "set null",
    }),
    /** Step 5.01: the sample a self-serve team starts with, so its checklist can tell the sample from the team's own work. */
    setup: text("setup", { mode: "json" }).$type<TeamSetup>(),
    /**
     * Step 5.04: the plan the team is on, one of `PLAN_IDS`. Read it with `planInForce`, which treats a broken value or
     * a plan past `planUntil` as the free plan. Granted by the operator's script (and, from step 5.05, by payment).
     */
    plan: text("plan").notNull().default("free"),
    /** Step 5.04: when a paid plan ends, UTC ms. Null means it doesn't end. */
    planUntil: integer("plan_until"),
    /**
     * Step 5.05: the team's subscription at the payment provider, as its webhooks last said. Only lib/billing writes
     * these, and `plan` and `plan_until` with them. Null status means the team has never paid.
     */
    billingStatus: text("billing_status", {
      enum: ["trialing", "active", "past_due", "paused", "canceled"],
    }),
    /** The provider's ids. One customer may pay for several teams, so only the subscription is unique. */
    billingCustomerId: text("billing_customer_id"),
    billingSubscriptionId: text("billing_subscription_id"),
    /** When the current paid period ends, when a cancellation the owner asked for takes effect, and when a failed
     * payment's grace runs out. UTC ms. */
    billingRenewsAt: integer("billing_renews_at"),
    billingCancelsAt: integer("billing_cancels_at"),
    billingGraceUntil: integer("billing_grace_until"),
    /** When the newest event applied to the team happened at the provider, so an older one arriving late is ignored. */
    billingEventAt: integer("billing_event_at"),
    /**
     * Step 5.06: the owner asked to delete the team. Until `deletion_due_at` (30 days later) it can be brought back;
     * then the cron removes every row and file. Only the owner can use the team meanwhile.
     */
    deletionRequestedAt: integer("deletion_requested_at"),
    deletionDueAt: integer("deletion_due_at"),
    deletionRequestedBy: text("deletion_requested_by"),
    /**
     * Step 5.07: the operator suspended the team. Everyone can still sign in, read and export, but nothing changes until
     * the operator restores it. Why, and who, is in `operator_audit`, never here, so it stays out of the team's export.
     */
    suspendedAt: integer("suspended_at"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("teams_slug_idx").on(t.slug),
    index("teams_created_by_idx").on(t.createdBy),
    uniqueIndex("teams_billing_subscription_idx").on(t.billingSubscriptionId),
  ],
);

/** A person. Their place in each team is a `members` row. */
export const users = sqliteTable(
  "users",
  {
    id: id(),
    /**
     * Google's id for the account, from before step 5.03. No longer read or written: every way in, Google included, is
     * a row in `sign_in_methods`. Migration 0038 copied these there.
     */
    googleSub: text("google_sub"),
    email: text("email").notNull(),
    name: text("name").notNull(),
    avatarUrl: text("avatar_url"),
    /** The team they used last. Signing in opens it again if they are still an active member there. */
    currentTeamId: text("current_team_id").references(() => teams.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("users_google_sub_idx").on(t.googleSub)],
);

export const members = sqliteTable(
  "members",
  {
    id: id(),
    teamId: teamId(),
    /** Null until they first sign in. */
    userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    /** Their Google address, trimmed and lowercased. Signing in with it links this row to a user (step 1.06). */
    email: text("email"),
    role: text("role", { enum: ["owner", "admin", "lead", "member", "guest"] }).notNull(),
    endsOn: integer("ends_on"),
    status: text("status", { enum: ["invited", "active", "revoked", "ended"] })
      .notNull()
      .default("invited"),
    /** What Restore puts back: the status they had when they were revoked. */
    statusBeforeRevoke: text("status_before_revoke", { enum: ["invited", "active", "ended"] }),
    quietHours: text("quiet_hours", { mode: "json" }).$type<{ start: string; end: string }>(),
    notifySummary: integer("notify_summary", { mode: "boolean" }).notNull().default(true),
    notifyDone: integer("notify_done", { mode: "boolean" }).notNull().default(true),
    notifyOverdue: integer("notify_overdue", { mode: "boolean" }).notNull().default(true),
    /** Step 5.02: the daily summary by email too. Off until they turn it on. */
    emailSummary: integer("email_summary", { mode: "boolean" }).notNull().default(false),
    /** Step 5.02: an email when the weekly review is ready. Off until they turn it on. */
    emailReview: integer("email_review", { mode: "boolean" }).notNull().default(false),
    /**
     * Step 2.09: the playbook whose tasks they get when they first sign in (a `templates` id). Cleared in the same
     * statement that claims it, so it fires once.
     */
    playbookId: text("playbook_id"),
    /** Step 2.11: their public portfolio at /p/<handle>. Off unless they turn it on; never indexed unless they allow it. */
    portfolioHandle: text("portfolio_handle"),
    portfolioOn: integer("portfolio_on", { mode: "boolean" }),
    portfolioIndexable: integer("portfolio_indexable", { mode: "boolean" }),
    /** Step 2.12: their handover note, markdown. Read by owners, admins and the leads of their branches. */
    handoverMd: text("handover_md"),
    handoverUpdatedAt: integer("handover_updated_at"),
    /** Step 4.03: the language they'd rather read guides in, from the team's list. Null: as written. */
    preferredLanguage: text("preferred_language"),
    /** Step 5.06: when their personal details were removed at their request. Their name reads "Former member". */
    erasedAt: integer("erased_at"),
    /**
     * Step 5.09: their check-in streak as it stood on a recent day, so the next count stops there instead of reading a
     * year of check-ins. Cleared when the team's working days or their away days change.
     */
    streakAnchor: text("streak_anchor", { mode: "json" }).$type<StreakAnchor>(),
    /** Step 5.09: their finished and late tasks over the at-risk lookback, as counted on `day` (a team day). */
    lateRecord: text("late_record", { mode: "json" }).$type<{
      day: string;
      finished: number;
      late: number;
    }>(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("members_portfolio_handle_idx")
      .on(t.portfolioHandle)
      .where(sql`${t.portfolioHandle} IS NOT NULL`),
    index("members_team_idx").on(t.teamId),
    index("members_user_idx").on(t.userId),
    uniqueIndex("members_team_email_idx")
      .on(t.teamId, t.email)
      .where(sql`${t.email} IS NOT NULL`),
  ],
);

export const sessions = sqliteTable(
  "sessions",
  {
    id: id(),
    /** Who signed in. A session belongs to an account and is open in one team at a time: `teamId` and `memberId`. */
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    teamId: teamId(),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    deviceName: text("device_name"),
    /** Step 5.03: the way this device signed in. Null for sessions from before then, which were all Google. */
    signInMethodId: text("sign_in_method_id").references(() => signInMethods.id, {
      onDelete: "set null",
    }),
    lastSeenAt: integer("last_seen_at").notNull(),
    expiresAt: integer("expires_at").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("sessions_token_hash_idx").on(t.tokenHash),
    index("sessions_member_idx").on(t.memberId),
    index("sessions_user_idx").on(t.userId),
  ],
);

export const joinAttempts = sqliteTable(
  "join_attempts",
  {
    ipOrTeamKey: text("ip_or_team_key").notNull(),
    windowStart: integer("window_start").notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.ipOrTeamKey, t.windowStart] })],
);

export const projects = sqliteTable(
  "projects",
  {
    id: id(),
    teamId: teamId(),
    parentId: text("parent_id").references((): AnySQLiteColumn => projects.id),
    name: text("name").notNull(),
    status: text("status", { enum: ["live", "building", "planned"] })
      .notNull()
      .default("planned"),
    /** The member in charge. A lead can edit this project and everything under it. */
    ownerMemberId: text("owner_member_id").references((): AnySQLiteColumn => members.id, {
      onDelete: "set null",
    }),
    sort: integer("sort").notNull().default(0),
    archivedAt: integer("archived_at"),
    createdAt: createdAt(),
  },
  (t) => [index("projects_team_parent_idx").on(t.teamId, t.parentId)],
);

export const projectAccess = sqliteTable(
  "project_access",
  {
    teamId: teamId(),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.memberId, t.projectId] }),
    index("project_access_project_idx").on(t.projectId),
  ],
);

export const prompts = sqliteTable(
  "prompts",
  {
    id: id(),
    teamId: teamId(),
    title: text("title").notNull(),
    tag: text("tag"),
    currentVersion: integer("current_version").notNull().default(1),
    archivedAt: integer("archived_at"),
    createdAt: createdAt(),
  },
  (t) => [index("prompts_team_idx").on(t.teamId)],
);

export const promptVersions = sqliteTable(
  "prompt_versions",
  {
    id: id(),
    teamId: teamId(),
    promptId: text("prompt_id")
      .notNull()
      .references(() => prompts.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    body: text("body").notNull(),
    note: text("note"),
    authorId: text("author_id")
      .notNull()
      .references(() => members.id),
    /** Step 3.01: 'claude' when written through the Claude connector, shown as "via Claude". */
    via: text("via", { enum: ["claude"] }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("prompt_versions_prompt_version_idx").on(t.promptId, t.version)],
);

export const promptAnswers = sqliteTable(
  "prompt_answers",
  {
    teamId: teamId(),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    promptId: text("prompt_id")
      .notNull()
      .references(() => prompts.id, { onDelete: "cascade" }),
    values: text("values", { mode: "json" }).notNull().$type<Record<string, string>>(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.memberId, t.promptId] })],
);

/**
 * Step 1.12: how to do a kind of work, in Markdown. A guide with a project is that project's guide; one with none is
 * the team's. `body_md` and `version` are the current version, also kept in `guide_versions`.
 */
export const guides = sqliteTable(
  "guides",
  {
    id: id(),
    teamId: teamId(),
    projectId: text("project_id").references(() => projects.id),
    title: text("title").notNull(),
    bodyMd: text("body_md").notNull(),
    version: integer("version").notNull().default(1),
    updatedBy: text("updated_by")
      .notNull()
      .references(() => members.id),
    updatedAt: integer("updated_at").notNull(),
    archivedAt: integer("archived_at"),
    createdAt: createdAt(),
  },
  (t) => [index("guides_team_project_idx").on(t.teamId, t.projectId)],
);

/** Every saved version of a guide. Restoring copies an old one into a new version, so history only grows. */
export const guideVersions = sqliteTable(
  "guide_versions",
  {
    teamId: teamId(),
    guideId: text("guide_id")
      .notNull()
      .references(() => guides.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    bodyMd: text("body_md").notNull(),
    updatedBy: text("updated_by")
      .notNull()
      .references(() => members.id),
    /** Step 3.01: 'claude' when written through the Claude connector, shown as "via Claude". */
    via: text("via", { enum: ["claude"] }),
    at: integer("at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.guideId, t.version] })],
);

export const tasks = sqliteTable(
  "tasks",
  {
    id: id(),
    teamId: teamId(),
    /** Per team, from `teams.task_seq`. Shown as `<task_prefix>-<number>`. */
    number: integer("number"),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    title: text("title").notNull(),
    details: text("details"),
    /** Markdown: what the finished work looks like. */
    doneExampleMd: text("done_example_md"),
    assigneeId: text("assignee_id").references(() => members.id),
    reviewerId: text("reviewer_id").references(() => members.id),
    createdBy: text("created_by")
      .notNull()
      .references(() => members.id),
    status: text("status", { enum: ["todo", "doing", "submitted", "changes_requested", "done"] })
      .notNull()
      .default("todo"),
    priority: text("priority", { enum: ["low", "normal", "high"] })
      .notNull()
      .default("normal"),
    dueAt: integer("due_at"),
    promptVersionId: text("prompt_version_id").references(() => promptVersions.id),
    remindBefore: integer("remind_before", { mode: "boolean" }).notNull().default(true),
    remindAtDeadline: integer("remind_at_deadline", { mode: "boolean" }).notNull().default(true),
    doneAt: integer("done_at"),
    /** Set when the work is first approved (step 1.13): true if that was on the first round. */
    acceptedFirstTime: integer("accepted_first_time", { mode: "boolean" }),
    archivedAt: integer("archived_at"),
    /** Step 3.01: 'claude' when written through the Claude connector, shown as "via Claude". */
    via: text("via", { enum: ["claude"] }),
    createdAt: createdAt(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("tasks_team_number_idx").on(t.teamId, t.number),
    // Step 5.09: a year of work is mostly done tasks, so every everyday read goes through an index that starts with the
    // team and puts the status before any range, and asks for open work as `status IN (OPEN_TASK_STATUSES)`. Then
    // SQLite seeks straight to the open tasks (or the done ones in a window) and never walks the year. docs/scale.md.
    index("tasks_team_assignee_status_idx").on(t.teamId, t.assigneeId, t.status, t.dueAt),
    // Covers the map's counts of open work (step 5.09): read from the index alone, one row per open task.
    index("tasks_team_status_project_idx").on(
      t.teamId,
      t.status,
      t.projectId,
      t.assigneeId,
      t.archivedAt,
      t.dueAt,
      t.updatedAt,
    ),
    index("tasks_team_status_done_idx").on(t.teamId, t.status, t.doneAt),
    index("tasks_team_due_idx").on(t.teamId, t.dueAt),
    index("tasks_team_prompt_idx").on(t.teamId, t.promptVersionId),
    index("tasks_assignee_due_idx").on(t.assigneeId, t.dueAt),
    index("tasks_project_status_idx").on(t.projectId, t.status),
    index("tasks_team_project_idx").on(t.teamId, t.projectId),
    // Home's "To review" list (step 1.13), inside the team since step 5.09.
    index("tasks_team_reviewer_status_idx").on(t.teamId, t.reviewerId, t.status),
  ],
);

export const checklistItems = sqliteTable(
  "checklist_items",
  {
    id: id(),
    teamId: teamId(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    done: integer("done", { mode: "boolean" }).notNull().default(false),
    sort: integer("sort").notNull().default(0),
  },
  // Covers the at-risk report's progress counts (step 5.09).
  (t) => [index("checklist_items_task_idx").on(t.taskId, t.teamId, t.done)],
);

export const comments = sqliteTable(
  "comments",
  {
    id: id(),
    teamId: teamId(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    authorId: text("author_id")
      .notNull()
      .references(() => members.id),
    body: text("body").notNull(),
    /** Step 3.01: 'claude' when written through the Claude connector, shown as "via Claude". */
    via: text("via", { enum: ["claude"] }),
    createdAt: createdAt(),
  },
  (t) => [
    // Step 5.09: the task and the time, so "last comment on each task" reads one row per task.
    // Covers the at-risk report's "last comment" per task (step 5.09).
    index("comments_task_created_idx").on(t.taskId, t.createdAt, t.teamId),
    // The map looks for comments from the last 5 days (step 1.15).
    index("comments_team_created_idx").on(t.teamId, t.createdAt),
  ],
);

export const mentions = sqliteTable(
  "mentions",
  {
    teamId: teamId(),
    commentId: text("comment_id")
      .notNull()
      .references(() => comments.id, { onDelete: "cascade" }),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.commentId, t.memberId] })],
);

export const attachments = sqliteTable(
  "attachments",
  {
    id: id(),
    teamId: teamId(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    /** Set when the file was handed in with a submission (step 2.06). */
    submissionId: text("submission_id").references(() => submissions.id, { onDelete: "set null" }),
    r2Key: text("r2_key").notNull(),
    filename: text("filename").notNull(),
    size: integer("size").notNull(),
    type: text("type").notNull(),
    uploadedBy: text("uploaded_by")
      .notNull()
      .references(() => members.id),
    createdAt: createdAt(),
  },
  (t) => [index("attachments_task_idx").on(t.taskId)],
);

export type TemplateStep = {
  dayOffset: number;
  title: string;
  description?: string;
  checklist?: string[];
  defaultAssigneeId?: string;
  /** Step 2.09: goes to "the new person" the template is used for. */
  forNewPerson?: true;
  guideId?: string;
  promptId?: string;
  /** Step 2.10: skill ids each task from this step carries. */
  skillIds?: string[];
};
export type TemplateRepeat = { weekday: number; time: string };

export const templates = sqliteTable(
  "templates",
  {
    id: id(),
    teamId: teamId(),
    title: text("title").notNull(),
    steps: text("steps", { mode: "json" }).notNull().$type<TemplateStep[]>(),
    repeatRule: text("repeat_rule", { mode: "json" }).$type<TemplateRepeat>(),
    // Where a repeating template's or a playbook's tasks go, and when a repeat is next due.
    projectId: text("project_id").references(() => projects.id),
    /** Step 2.09: set when this is the onboarding playbook offered for people added with this role. */
    playbookRole: text("playbook_role", { enum: ["admin", "lead", "member"] }),
    nextRunAt: integer("next_run_at"),
    createdBy: text("created_by").references(() => members.id),
    archivedAt: integer("archived_at"),
    createdAt: createdAt(),
  },
  (t) => [
    index("templates_team_idx").on(t.teamId),
    index("templates_next_run_idx").on(t.nextRunAt),
  ],
);

export const checkins = sqliteTable(
  "checkins",
  {
    id: id(),
    teamId: teamId(),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    day: text("day").notNull(),
    done: text("done"),
    blocked: text("blocked"),
    next: text("next"),
    /**
     * Step 1.14: the flag owners, admins and the branch lead see. Set when a check-in says what blocks them; cleared
     * when they post one that doesn't, or when someone who may resolve it marks it resolved. The words stay.
     */
    isBlocked: integer("is_blocked", { mode: "boolean" }).notNull().default(false),
    // No foreign key: SQLite can't add one with ON DELETE through ALTER TABLE, and a team's rows go together.
    resolvedBy: text("resolved_by"),
    resolvedAt: integer("resolved_at"),
    createdAt: createdAt(),
    updatedAt: integer("updated_at"),
  },
  (t) => [
    uniqueIndex("checkins_member_day_idx").on(t.memberId, t.day),
    index("checkins_team_day_idx").on(t.teamId, t.day),
  ],
);

export const notifications = sqliteTable(
  "notifications",
  {
    id: id(),
    teamId: teamId(),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    body: text("body"),
    link: text("link"),
    readAt: integer("read_at"),
    createdAt: createdAt(),
  },
  (t) => [
    index("notifications_member_read_idx").on(t.memberId, t.readAt),
    index("notifications_member_kind_idx").on(t.memberId, t.kind, t.createdAt),
    // Step 5.09: the newest page of a member's list, without sorting the year behind it.
    index("notifications_member_id_idx").on(t.memberId, t.id),
  ],
);

export const pushSubscriptions = sqliteTable(
  "push_subscriptions",
  {
    id: id(),
    teamId: teamId(),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    sessionId: text("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    platform: text("platform", { enum: ["web", "ios", "android"] }).notNull(),
    endpoint: text("endpoint"),
    p256dh: text("p256dh"),
    auth: text("auth"),
    expoToken: text("expo_token"),
    appVersion: text("app_version"),
    createdAt: createdAt(),
  },
  (t) => [index("push_subscriptions_member_idx").on(t.memberId)],
);

export const reminders = sqliteTable(
  "reminders",
  {
    id: id(),
    teamId: teamId(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    fireAt: integer("fire_at").notNull(),
    kind: text("kind").notNull(),
    sentAt: integer("sent_at"),
  },
  (t) => [
    index("reminders_fire_sent_idx").on(t.fireAt, t.sentAt),
    index("reminders_task_idx").on(t.taskId),
  ],
);

/** Days a member is away (step 2.08): calendar days in the team's timezone, both ends included. */
export const unavailableDays = sqliteTable(
  "unavailable_days",
  {
    id: id(),
    teamId: teamId(),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    fromDay: text("from_day").notNull(),
    toDay: text("to_day").notNull(),
    reason: text("reason", { enum: ["exams", "leave", "other"] }).notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("unavailable_days_team_to_idx").on(t.teamId, t.toDay),
    index("unavailable_days_member_to_idx").on(t.memberId, t.toDay),
  ],
);

export const auditLog = sqliteTable(
  "audit_log",
  {
    id: id(),
    teamId: teamId(),
    actorId: text("actor_id"),
    source: text("source", { enum: ["web", "connector", "api", "cron"] })
      .notNull()
      .default("web"),
    action: text("action").notNull(),
    target: text("target"),
    targetKind: text("target_kind"),
    targetId: text("target_id"),
    detail: text("detail", { mode: "json" }).$type<Record<string, unknown>>(),
    at: integer("at").notNull(),
  },
  (t) => [index("audit_log_team_at_idx").on(t.teamId, t.at)],
);

export const cronRuns = sqliteTable("cron_runs", {
  name: text("name").primaryKey(),
  lastRunAt: integer("last_run_at").notNull(),
});

/** Guides picked for a task (step 1.12). They come before the project's own guide. */
export const taskGuides = sqliteTable(
  "task_guides",
  {
    teamId: teamId(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    guideId: text("guide_id")
      .notNull()
      .references(() => guides.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.taskId, t.guideId] }),
    index("task_guides_guide_idx").on(t.guideId),
  ],
);

/** The team's skill names (step 2.10). `nameKey` is the lowercased name, so "React" and "react" are one skill. */
export const skills = sqliteTable(
  "skills",
  {
    id: id(),
    teamId: teamId(),
    name: text("name").notNull(),
    nameKey: text("name_key").notNull(),
    createdBy: text("created_by").references(() => members.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("skills_team_name_idx").on(t.teamId, t.nameKey)],
);

/** Up to five skills per task (step 2.10). A person's record is counted from these and the task's status. */
export const taskSkills = sqliteTable(
  "task_skills",
  {
    teamId: teamId(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    skillId: text("skill_id")
      .notNull()
      .references(() => skills.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.taskId, t.skillId] }),
    // Two columns each, so a lookup by task or by skill inside a team never falls back to scanning the whole team's
    // tags (step 2.14: the skills list read skills × tags before this).
    index("task_skills_skill_team_idx").on(t.skillId, t.teamId),
    index("task_skills_team_task_idx").on(t.teamId, t.taskId),
  ],
);

/**
 * Certificates and experience letters (step 2.11). A row exists only once it is issued, so nothing about it can be
 * reached before then. `public_id` is 128 random bits for the verify link; `id` is never shown publicly.
 */
export const certificates = sqliteTable(
  "certificates",
  {
    id: id(),
    publicId: text("public_id").notNull(),
    teamId: teamId(),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id),
    kind: text("kind", { enum: ["certificate", "letter"] }).notNull(),
    roleTitle: text("role_title").notNull(),
    fromDay: text("from_day").notNull(),
    toDay: text("to_day").notNull(),
    summaryMd: text("summary_md").notNull(),
    facts: text("facts", { mode: "json" }).notNull().$type<{
      tasksApproved: number;
      firstTime: number;
      topSkills: string[];
      taskTitles: string[];
    }>(),
    issuedBy: text("issued_by")
      .notNull()
      .references(() => members.id),
    issuedAt: integer("issued_at").notNull(),
    revokedAt: integer("revoked_at"),
    /** Hidden from the portfolio by an owner or admin. The verify page still answers. */
    hiddenAt: integer("hidden_at"),
  },
  (t) => [
    uniqueIndex("certificates_public_idx").on(t.publicId),
    index("certificates_team_member_idx").on(t.teamId, t.memberId),
  ],
);

/** Work handed in for review (step 1.13). One row per round. */
export const submissions = sqliteTable(
  "submissions",
  {
    id: id(),
    teamId: teamId(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id),
    noteMd: text("note_md").notNull().default(""),
    /** JSON array of https links. Stored as text, never fetched. */
    links: text("links", { mode: "json" }).$type<string[]>().notNull(),
    round: integer("round").notNull(),
    createdAt: createdAt(),
  },
  // Two hand-ins racing for the same round: the second fails here.
  (t) => [uniqueIndex("submissions_task_round_idx").on(t.taskId, t.round)],
);

/** The reviewer's answer to a submission. At most one per submission. */
export const reviews = sqliteTable(
  "reviews",
  {
    id: id(),
    teamId: teamId(),
    submissionId: text("submission_id")
      .notNull()
      .references(() => submissions.id, { onDelete: "cascade" }),
    reviewerId: text("reviewer_id")
      .notNull()
      .references(() => members.id),
    decision: text("decision", { enum: ["approved", "changes_requested"] }).notNull(),
    noteMd: text("note_md").notNull().default(""),
    createdAt: createdAt(),
  },
  // Two reviewers answering at once: the second fails here. The second index finds a team's approvals in a week.
  (t) => [
    uniqueIndex("reviews_submission_idx").on(t.submissionId),
    index("reviews_team_created_idx").on(t.teamId, t.createdAt),
  ],
);

/** Step 3.05: one "Nice work" per person on each approval on the shipped wall. */
export const shippedReactions = sqliteTable(
  "shipped_reactions",
  {
    id: id(),
    teamId: teamId(),
    reviewId: text("review_id")
      .notNull()
      .references(() => reviews.id, { onDelete: "cascade" }),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  // A double tap can't add two.
  (t) => [uniqueIndex("shipped_reactions_review_member_idx").on(t.reviewId, t.memberId)],
);

/**
 * People who asked to hear when TishU opens (step 1.18). It belongs to no team, because nobody here is in one yet.
 * One row per email; nothing else about them is kept.
 */
export const waitlist = sqliteTable(
  "waitlist",
  {
    id: id(),
    email: text("email").notNull(),
    teamSize: text("team_size", { enum: ["1", "2-5", "6-15", "16+"] }).notNull(),
    note: text("note").notNull().default(""),
    /** Step 5.01: when this address may create a team, where team creation is waitlist-only. */
    approvedAt: integer("approved_at"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("waitlist_email_idx").on(t.email)],
);

/**
 * Step 5.01: someone signed in with Google but in no team yet. The grant lets them create one and nothing else: it
 * reaches only /api/setup, lasts 30 minutes and is stored as a SHA-256 hash.
 */
export const setupGrants = sqliteTable(
  "setup_grants",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    /** Step 5.03: the way they signed in, carried to the session the new team opens. */
    signInMethodId: text("sign_in_method_id").references(() => signInMethods.id, {
      onDelete: "cascade",
    }),
    expiresAt: integer("expires_at").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("setup_grants_token_idx").on(t.tokenHash)],
);

// Step 3.01: the Claude connector. TishU is the OAuth authorisation server for its MCP endpoint. Every secret here
// (codes, tokens) is stored as a SHA-256 hash only.

/** An app that asked to connect: registered by DCR, or described by a Client ID Metadata Document at its URL. */
export const oauthClients = sqliteTable("oauth_clients", {
  /** A ULID for DCR clients; the metadata document's https URL for CIMD clients. */
  id: text("id").primaryKey(),
  kind: text("kind", { enum: ["dcr", "cimd"] }).notNull(),
  name: text("name").notNull(),
  redirectUris: text("redirect_uris", { mode: "json" }).$type<string[]>().notNull(),
  /** CIMD: when the document was last fetched. It is fetched again after a day. */
  fetchedAt: integer("fetched_at"),
  createdAt: createdAt(),
});

/** An authorisation code: single use, 5 minutes, bound to the PKCE challenge and the redirect URI. */
export const oauthCodes = sqliteTable(
  "oauth_codes",
  {
    id: id(),
    teamId: teamId(),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClients.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull(),
    redirectUri: text("redirect_uri").notNull(),
    codeChallenge: text("code_challenge").notNull(),
    scopes: text("scopes", { mode: "json" }).$type<string[]>().notNull(),
    expiresAt: integer("expires_at").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("oauth_codes_hash_idx").on(t.codeHash)],
);

/** One approval: one member of one team, for one app. Team → Connected apps lists and revokes these. */
export const connectorGrants = sqliteTable(
  "connector_grants",
  {
    id: id(),
    teamId: teamId(),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClients.id, { onDelete: "cascade" }),
    clientName: text("client_name").notNull(),
    scopes: text("scopes", { mode: "json" }).$type<string[]>().notNull(),
    lastUsedAt: integer("last_used_at"),
    revokedAt: integer("revoked_at"),
    createdAt: createdAt(),
  },
  (t) => [
    index("connector_grants_team_idx").on(t.teamId, t.revokedAt),
    index("connector_grants_member_idx").on(t.memberId),
  ],
);

/** Access tokens (1 hour) and refresh tokens (30 days, rotated: each is used once). */
export const connectorTokens = sqliteTable(
  "connector_tokens",
  {
    id: id(),
    grantId: text("grant_id")
      .notNull()
      .references(() => connectorGrants.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["access", "refresh"] }).notNull(),
    tokenHash: text("token_hash").notNull(),
    expiresAt: integer("expires_at").notNull(),
    /** Refresh tokens: when it was swapped for a new pair. Seen a second time, the grant is revoked. */
    usedAt: integer("used_at"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("connector_tokens_hash_idx").on(t.tokenHash),
    index("connector_tokens_grant_idx").on(t.grantId),
  ],
);

/**
 * Step 3.02: last week on one page. Compiled by the cron run on the team's Monday as a draft; owners and admins add
 * notes and publish it. `facts` is `WeeklyReviewFacts` from packages/shared.
 */
export const weeklyReviews = sqliteTable(
  "weekly_reviews",
  {
    id: id(),
    teamId: teamId(),
    /** The Monday the week starts, on the team's clock. */
    weekStart: text("week_start").notNull(),
    facts: text("facts", { mode: "json" }).notNull().$type<unknown>(),
    notesMd: text("notes_md").notNull().default(""),
    compiledAt: integer("compiled_at").notNull(),
    publishedAt: integer("published_at"),
    // No foreign key: a review outlives who published it, and a team's rows go together.
    publishedBy: text("published_by"),
  },
  (t) => [uniqueIndex("weekly_reviews_team_week_idx").on(t.teamId, t.weekStart)],
);

/** Step 3.03: the quarter's goals. At most five on track or at risk at once, per quarter. */
export const goals = sqliteTable(
  "goals",
  {
    id: id(),
    teamId: teamId(),
    title: text("title").notNull(),
    whyMd: text("why_md").notNull().default(""),
    /** `YYYY-Qn`, a calendar quarter on the team's clock. */
    quarter: text("quarter").notNull(),
    ownerMemberId: text("owner_member_id").references(() => members.id),
    progressMode: text("progress_mode", { enum: ["tasks", "manual"] }).notNull(),
    manualPercent: integer("manual_percent"),
    status: text("status", { enum: ["on_track", "at_risk", "done", "dropped"] })
      .notNull()
      .default("on_track"),
    archivedAt: integer("archived_at"),
    createdBy: text("created_by")
      .notNull()
      .references(() => members.id),
    createdAt: createdAt(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("goals_team_quarter_idx").on(t.teamId, t.quarter)],
);

/** The branches a goal's progress counts, with every branch under them. */
export const goalProjects = sqliteTable(
  "goal_projects",
  {
    goalId: text("goal_id")
      .notNull()
      .references(() => goals.id),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    teamId: teamId(),
  },
  (t) => [
    primaryKey({ columns: [t.goalId, t.projectId] }),
    index("goal_projects_team_idx").on(t.teamId),
  ],
);

/**
 * Step 3.04: the decision log. Rows are corrected for 24 hours and never after; a newer decision replaces one through
 * `supersedes_id`, and each decision is replaced at most once.
 */
export const decisions = sqliteTable(
  "decisions",
  {
    id: id(),
    teamId: teamId(),
    /** Null for a decision about the whole team. A task's decision follows the task's project. */
    projectId: text("project_id").references(() => projects.id),
    taskId: text("task_id").references(() => tasks.id),
    title: text("title").notNull(),
    decisionMd: text("decision_md").notNull(),
    whyMd: text("why_md").notNull().default(""),
    decidedBy: text("decided_by")
      .notNull()
      .references(() => members.id),
    /** `YYYY-MM-DD` on the team's clock. */
    decidedOn: text("decided_on").notNull(),
    supersedesId: text("supersedes_id").references((): AnySQLiteColumn => decisions.id),
    createdBy: text("created_by")
      .notNull()
      .references(() => members.id),
    createdAt: createdAt(),
  },
  (t) => [
    index("decisions_team_project_idx").on(t.teamId, t.projectId),
    index("decisions_task_idx").on(t.taskId),
    uniqueIndex("decisions_supersedes_idx").on(t.supersedesId),
  ],
);

/**
 * Step 3.07: how each project stood at the end of a team day, written once a day by the cron run and kept 180 days.
 * The counts and health are the project's own, not its branch's, so a member's view can roll up only what they see.
 */
export const mapSnapshots = sqliteTable(
  "map_snapshots",
  {
    teamId: teamId(),
    /** `YYYY-MM-DD` on the team's clock. */
    day: text("day").notNull(),
    // No foreign key: projects are archived, never deleted, and a team's rows go together.
    projectId: text("project_id").notNull(),
    open: integer("open").notNull(),
    overdue: integer("overdue").notNull(),
    done: integer("done").notNull(),
    health: text("health", { enum: HEALTH_LEVELS }).notNull(),
    reason: text("reason", { mode: "json" }).notNull().$type<unknown>(),
  },
  (t) => [primaryKey({ columns: [t.teamId, t.day, t.projectId] })],
);

/**
 * Step 3.09: quick capture. A member's private drafts, with no project, until they're made into tasks. Only the member
 * who wrote one ever reads it: every query filters by team and member.
 */
export const captures = sqliteTable(
  "captures",
  {
    id: id(),
    teamId: teamId(),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    details: text("details"),
    createdAt: createdAt(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("captures_member_idx").on(t.teamId, t.memberId, t.createdAt)],
);

/** Files pasted or shared into a draft. Made into a task, each becomes an attachment with the same id and R2 key. */
export const captureFiles = sqliteTable(
  "capture_files",
  {
    id: id(),
    teamId: teamId(),
    captureId: text("capture_id")
      .notNull()
      .references(() => captures.id, { onDelete: "cascade" }),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    r2Key: text("r2_key").notNull(),
    filename: text("filename").notNull(),
    size: integer("size").notNull(),
    type: text("type").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("capture_files_capture_idx").on(t.captureId)],
);

/**
 * Step 3.10: saved views on Tasks. A name, filters and a layout. The maker's own, or shared with the team by an owner,
 * admin or lead. Filters are JSON read through `readViewFilters`, so an old or odd value is dropped, never trusted.
 */
export const savedViews = sqliteTable(
  "saved_views",
  {
    id: id(),
    teamId: teamId(),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    filters: text("filters", { mode: "json" }).notNull().$type<unknown>(),
    layout: text("layout", { enum: ["board", "list"] }).notNull(),
    shared: integer("shared", { mode: "boolean" }).notNull().default(false),
    createdAt: createdAt(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    index("saved_views_member_idx").on(t.teamId, t.memberId),
    index("saved_views_shared_idx").on(t.teamId, t.shared),
  ],
);

/**
 * Step 5.10: a read-only link to one branch for people outside the team. Only a SHA-256 of the token is kept, so the
 * address is shown once, when it's made. The passcode is salted and hashed the same way; wrong tries are counted here
 * (never in KV) and lock the link for a while. A view is counted on the row.
 */
export const shareLinks = sqliteTable(
  "share_links",
  {
    id: id(),
    teamId: teamId(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    label: text("label").notNull().default(""),
    createdBy: text("created_by").references(() => members.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    expiresAt: integer("expires_at").notNull(),
    passcodeSalt: text("passcode_salt"),
    passcodeHash: text("passcode_hash"),
    showNames: integer("show_names", { mode: "boolean" }).notNull().default(false),
    revokedAt: integer("revoked_at"),
    views: integer("views").notNull().default(0),
    lastViewedAt: integer("last_viewed_at"),
    failedTries: integer("failed_tries").notNull().default(0),
    lockedUntil: integer("locked_until"),
  },
  (t) => [
    uniqueIndex("share_links_token_idx").on(t.tokenHash),
    index("share_links_team_project_idx").on(t.teamId, t.projectId),
  ],
);

/**
 * Step 5.11: a template or playbook a team sent to the public gallery. The steps are a scrubbed copy made when it was
 * sent (no people, projects, team or ids), so the team's later edits never leak. Listed only once an operator approves.
 */
export const galleryTemplates = sqliteTable(
  "gallery_templates",
  {
    id: id(),
    teamId: teamId(),
    /** 16 random bytes: the public address. */
    publicId: text("public_id").notNull(),
    // No foreign key: the team's template can be archived or deleted and the public copy stays as it was sent.
    sourceTemplateId: text("source_template_id"),
    title: text("title").notNull(),
    category: text("category", { enum: GALLERY_CATEGORIES }).notNull(),
    summary: text("summary").notNull(),
    kind: text("kind", { enum: ["template", "playbook"] }).notNull(),
    steps: text("steps", { mode: "json" }).notNull().$type<GalleryStep[]>(),
    status: text("status", { enum: GALLERY_STATUSES }).notNull().default("pending"),
    submittedBy: text("submitted_by").references(() => members.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    reviewedAt: integer("reviewed_at"),
    uses: integer("uses").notNull().default(0),
    reports: integer("reports").notNull().default(0),
  },
  (t) => [
    uniqueIndex("gallery_templates_public_idx").on(t.publicId),
    index("gallery_templates_status_idx").on(t.status, t.category),
    index("gallery_templates_team_idx").on(t.teamId),
  ],
);

/** Step 5.12: a job opening with a public page and form. */
export const openings = sqliteTable(
  "openings",
  {
    id: id(),
    teamId: teamId(),
    /** 16 random bytes: the public address. */
    publicId: text("public_id").notNull(),
    title: text("title").notNull(),
    descriptionMd: text("description_md").notNull().default(""),
    questions: text("questions", { mode: "json" }).notNull().$type<string[]>(),
    /** The template whose first step becomes each applicant's trial task, and the project it goes in. */
    trialTemplateId: text("trial_template_id").references(() => templates.id, {
      onDelete: "set null",
    }),
    projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
    open: integer("open", { mode: "boolean" }).notNull().default(true),
    createdBy: text("created_by").references(() => members.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("openings_public_idx").on(t.publicId),
    index("openings_team_idx").on(t.teamId),
  ],
);

/**
 * Step 5.12: someone who applied. Not a member: they never get a session. Deleted after the retention period unless
 * they were accepted, by the cron.
 */
export const applicants = sqliteTable(
  "applicants",
  {
    id: id(),
    teamId: teamId(),
    openingId: text("opening_id")
      .notNull()
      .references(() => openings.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** Lower case. Matched against the verified address of whoever signs in for a trial. */
    email: text("email").notNull(),
    answers: text("answers", { mode: "json" })
      .notNull()
      .$type<{ question: string; answer: string }[]>(),
    status: text("status", { enum: APPLICANT_STATUSES }).notNull().default("new"),
    /** No foreign key: the task is deleted with the applicant, by the code that deletes them. */
    trialTaskId: text("trial_task_id"),
    /** Set on "Accept": the member they became. They are then kept. */
    memberId: text("member_id").references(() => members.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    decidedAt: integer("decided_at"),
  },
  (t) => [
    uniqueIndex("applicants_opening_email_idx").on(t.openingId, t.email),
    index("applicants_team_idx").on(t.teamId, t.openingId, t.createdAt),
    index("applicants_email_status_idx").on(t.email, t.status),
    index("applicants_created_idx").on(t.createdAt),
    index("applicants_trial_task_idx").on(t.trialTaskId),
  ],
);

/** Step 5.12: an applicant's hand-in of their trial task, and the reviewer's answer. */
export const trialSubmissions = sqliteTable(
  "trial_submissions",
  {
    id: id(),
    teamId: teamId(),
    applicantId: text("applicant_id")
      .notNull()
      .references(() => applicants.id, { onDelete: "cascade" }),
    taskId: text("task_id").notNull(),
    noteMd: text("note_md").notNull().default(""),
    links: text("links", { mode: "json" }).$type<string[]>().notNull(),
    round: integer("round").notNull(),
    createdAt: createdAt(),
    decision: text("decision", { enum: ["approved", "changes_requested"] }),
    reviewNoteMd: text("review_note_md"),
    reviewerId: text("reviewer_id").references(() => members.id, { onDelete: "set null" }),
    reviewedAt: integer("reviewed_at"),
  },
  (t) => [uniqueIndex("trial_submissions_applicant_round_idx").on(t.applicantId, t.round)],
);

/**
 * Step 5.12: a verified account whose address matches an applicant on trial. Like a setup grant it reaches only its own
 * path, /api/trial, and is stored as a SHA-256 hash.
 */
export const trialPasses = sqliteTable(
  "trial_passes",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    expiresAt: integer("expires_at").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("trial_passes_token_idx").on(t.tokenHash),
    index("trial_passes_expires_idx").on(t.expiresAt),
  ],
);

/**
 * Step 4.01: one row per call to the AI API, kept for budgets and the AI page. It never holds a prompt, an answer or
 * any text a person wrote: only who, which feature, which model, the token counts, the estimated cost and how it ended.
 */
export const aiUsage = sqliteTable(
  "ai_usage",
  {
    id: id(),
    teamId: teamId(),
    /** Null once the member row is gone, so the team's spend still counts toward its budget. */
    memberId: text("member_id").references(() => members.id, { onDelete: "set null" }),
    feature: text("feature").notNull(),
    model: text("model").notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    /** Millionths of a US dollar, from the token counts and the prices in the environment. */
    estimatedCost: integer("estimated_cost").notNull().default(0),
    outcome: text("outcome", {
      enum: ["ok", "invalid_answer", "refused", "timeout", "failed"],
    }).notNull(),
    at: integer("at").notNull(),
  },
  (t) => [
    index("ai_usage_team_at_idx").on(t.teamId, t.at),
    index("ai_usage_member_idx").on(t.memberId, t.feature, t.at),
  ],
);

/**
 * Step 4.03: AI answers kept so the same content is never paid for twice. The hash covers the feature, the prompt's
 * version, the language and the source, so an edit (or a new prompt) is a new row. Kept per team, never shared.
 */
export const aiCache = sqliteTable(
  "ai_cache",
  {
    id: id(),
    teamId: teamId(),
    feature: text("feature").notNull(),
    /** The language asked for, or "" for Explain. */
    language: text("language").notNull().default(""),
    contentHash: text("content_hash").notNull(),
    answer: text("answer").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("ai_cache_key_idx").on(t.teamId, t.feature, t.language, t.contentHash),
    index("ai_cache_created_idx").on(t.createdAt),
  ],
);

/**
 * Step 4.05: the pre-review of one hand-in, made the first time a reviewer opens it and kept so it isn't paid for
 * twice. Only reviewers read it. It goes with the hand-in.
 */
export const aiPreReviews = sqliteTable(
  "ai_pre_reviews",
  {
    id: id(),
    teamId: teamId(),
    submissionId: text("submission_id")
      .notNull()
      .references(() => submissions.id, { onDelete: "cascade" }),
    /** The `PreReview` as JSON. */
    answer: text("answer", { mode: "json" }).notNull().$type<unknown>(),
    promptVersion: integer("prompt_version").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("ai_pre_reviews_submission_idx").on(t.submissionId)],
);

/**
 * Step 4.06: questions asked on a task and what the AI answered. They follow the task's access rules: anyone who can
 * see the task sees them. `answer` is null when the task's material didn't hold it.
 */
export const taskQuestions = sqliteTable(
  "task_questions",
  {
    id: id(),
    teamId: teamId(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id),
    question: text("question").notNull(),
    answer: text("answer"),
    answeredFrom: text("answered_from", { enum: ["guide", "task", "not_found"] }).notNull(),
    /** The words of the guide or task the answer relied on, found there. */
    quote: text("quote"),
    /** The guide quoted, when the answer came from one. */
    guideId: text("guide_id").references(() => guides.id, { onDelete: "set null" }),
    at: integer("at").notNull(),
  },
  (t) => [index("task_questions_task_idx").on(t.taskId, t.at)],
);

/**
 * Step 4.06: the guides a question was asked against, so each guide's "Questions with no answer" list can find the
 * questions it couldn't answer.
 */
export const taskQuestionGuides = sqliteTable(
  "task_question_guides",
  {
    teamId: teamId(),
    questionId: text("question_id")
      .notNull()
      .references(() => taskQuestions.id, { onDelete: "cascade" }),
    guideId: text("guide_id")
      .notNull()
      .references(() => guides.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.questionId, t.guideId] }),
    index("task_question_guides_guide_idx").on(t.guideId),
  ],
);

/**
 * Step 4.08: monthly updates for the team, a mentor or investors, written by owners and admins (often from an AI
 * draft) and kept per team. `facts` is the `UpdateFact[]` the update was drafted from, as it stood when first saved,
 * so its numbers can still be checked later.
 */
export const teamUpdates = sqliteTable(
  "team_updates",
  {
    id: id(),
    teamId: teamId(),
    /** `YYYY-MM` on the team's clock. */
    month: text("month").notNull(),
    audience: text("audience", { enum: ["team", "mentor", "investor"] }).notNull(),
    bodyMd: text("body_md").notNull().default(""),
    facts: text("facts", { mode: "json" }).notNull().$type<unknown>(),
    // No foreign keys: an update outlives who wrote it, and a team's rows go together.
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
    updatedBy: text("updated_by"),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("team_updates_team_month_idx").on(t.teamId, t.month)],
);

// Step 5.02: email. Addresses are kept only as SHA-256 hashes of the trimmed, lowercased address.

/** One email we tried to send, and what became of it. The send limits count `sent` rows from the last day. */
export const emailLog = sqliteTable(
  "email_log",
  {
    id: id(),
    teamId: text("team_id").references(() => teams.id, { onDelete: "set null" }),
    memberId: text("member_id").references(() => members.id, { onDelete: "set null" }),
    toHash: text("to_hash").notNull(),
    kind: text("kind", { enum: EMAIL_KINDS }).notNull(),
    status: text("status", {
      enum: ["sent", "failed", "suppressed", "limited", "bounced", "complained"],
    }).notNull(),
    /** The email service's id for it, so a bounce or complaint can find this row. */
    providerId: text("provider_id"),
    /** SHA-256 of this email's one-click unsubscribe token. Null on invites, which can't be turned off. */
    unsubHash: text("unsub_hash"),
    createdAt: createdAt(),
  },
  (t) => [
    index("email_log_created_idx").on(t.createdAt),
    index("email_log_team_created_idx").on(t.teamId, t.createdAt),
    index("email_log_provider_idx").on(t.providerId),
    index("email_log_member_kind_idx").on(t.memberId, t.kind, t.createdAt),
    uniqueIndex("email_log_unsub_idx").on(t.unsubHash),
  ],
);

/** Addresses we no longer email because they bounced for good or the person marked us as spam. */
export const emailSuppressions = sqliteTable("email_suppressions", {
  toHash: text("to_hash").primaryKey(),
  reason: text("reason", { enum: ["bounced", "complained"] }).notNull(),
  createdAt: createdAt(),
});

/**
 * Step 5.03: the ways into an account. `subject` is the provider's own id for the person: Google's `sub`, Microsoft's
 * tenant and object ids, or for an email code the address itself. `email` is the address this way last proved.
 */
export const signInMethods = sqliteTable(
  "sign_in_methods",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider", { enum: ["google", "microsoft", "email"] }).notNull(),
    subject: text("subject").notNull(),
    email: text("email").notNull(),
    createdAt: createdAt(),
    lastUsedAt: integer("last_used_at"),
  },
  (t) => [
    uniqueIndex("sign_in_methods_subject_idx").on(t.provider, t.subject),
    index("sign_in_methods_user_idx").on(t.userId),
    index("sign_in_methods_email_idx").on(t.email),
  ],
);

/**
 * Step 5.03: six-digit sign-in codes. Only a salted hash of the code is kept; a code works once, for 10 minutes, and
 * dies after 5 wrong tries.
 */
export const emailCodes = sqliteTable(
  "email_codes",
  {
    id: id(),
    emailHash: text("email_hash").notNull(),
    codeHash: text("code_hash").notNull(),
    attempts: integer("attempts").notNull().default(0),
    expiresAt: integer("expires_at").notNull(),
    usedAt: integer("used_at"),
    createdAt: createdAt(),
  },
  (t) => [
    index("email_codes_email_idx").on(t.emailHash, t.createdAt),
    index("email_codes_expires_idx").on(t.expiresAt),
  ],
);

/**
 * Step 5.05: every payment webhook that passed the signature check, kept as received. `event_id` is the provider's,
 * and unique, so an event delivered twice is recorded and applied once. `outcome` says what it did to the team.
 * Kept when the team is deleted: it is the record of money taken.
 */
export const billingEvents = sqliteTable(
  "billing_events",
  {
    id: id(),
    provider: text("provider", { enum: ["paddle"] }).notNull(),
    eventId: text("event_id").notNull(),
    type: text("type").notNull(),
    teamId: text("team_id").references(() => teams.id, { onDelete: "set null" }),
    /** When it happened at the provider, and when TishU received it. UTC ms. */
    occurredAt: integer("occurred_at").notNull(),
    receivedAt: integer("received_at").notNull(),
    outcome: text("outcome", {
      enum: ["applied", "recorded", "stale", "no_team", "unknown_price", "other_subscription"],
    }).notNull(),
    payload: text("payload").notNull(),
  },
  (t) => [
    uniqueIndex("billing_events_provider_event_idx").on(t.provider, t.eventId),
    index("billing_events_team_idx").on(t.teamId, t.occurredAt),
  ],
);

/**
 * Step 5.06: a zip of a team's data (kind "team", asked for by the owner) or of one member's (kind "personal"). Built
 * in pieces, by the cron and while the page is open, into one R2 object; downloaded through a short-lived link on the
 * files hostname, then deleted after `EXPORT_KEEP_DAYS`.
 */
export const dataExports = sqliteTable(
  "data_exports",
  {
    id: id(),
    teamId: teamId(),
    kind: text("kind", { enum: ["team", "personal"] }).notNull(),
    /** Who asked. For a personal export, also whose data it holds. */
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    status: text("status", { enum: ["building", "ready", "failed", "expired"] }).notNull(),
    /** Where the build has got to (data/export.ts). Internal; never sent to the browser or put in an export. */
    state: text("state", { mode: "json" }).notNull().$type<Record<string, unknown>>(),
    progress: integer("progress").notNull().default(0),
    bytes: integer("bytes"),
    /** The R2 multipart upload the zip is written into. Internal. */
    uploadId: text("upload_id"),
    /** Only one piece runs at a time: whoever sets this first, until it passes. */
    leaseUntil: integer("lease_until"),
    error: text("error"),
    createdAt: createdAt(),
    readyAt: integer("ready_at"),
    expiresAt: integer("expires_at"),
  },
  (t) => [
    index("data_exports_team_idx").on(t.teamId, t.createdAt),
    index("data_exports_status_idx").on(t.status),
  ],
);

/** The finished entries of an export's zip, for its central directory. Gone with the export. */
export const dataExportEntries = sqliteTable(
  "data_export_entries",
  {
    exportId: text("export_id")
      .notNull()
      .references(() => dataExports.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    path: text("path").notNull(),
    /** Where its local header starts in the zip, its CRC-32 and its size in bytes. */
    offset: integer("offset").notNull(),
    crc: integer("crc").notNull(),
    size: integer("size").notNull(),
  },
  (t) => [primaryKey({ columns: [t.exportId, t.seq] })],
);

/** The parts of an export's zip already uploaded to R2, for completing the upload. */
export const dataExportParts = sqliteTable(
  "data_export_parts",
  {
    exportId: text("export_id")
      .notNull()
      .references(() => dataExports.id, { onDelete: "cascade" }),
    partNumber: integer("part_number").notNull(),
    etag: text("etag").notNull(),
  },
  (t) => [primaryKey({ columns: [t.exportId, t.partNumber] })],
);

/**
 * Step 5.06: a deleted team, recorded without its content: no name, nothing anyone wrote. `id` is the team's former
 * id. While `status` is "purging", `state` says how far the removal has got.
 */
export const deletedTeams = sqliteTable("deleted_teams", {
  id: id(),
  requestedAt: integer("requested_at").notNull(),
  startedAt: integer("started_at").notNull(),
  finishedAt: integer("finished_at"),
  status: text("status", { enum: ["purging", "done"] }).notNull(),
  state: text("state", { mode: "json" }).notNull().$type<Record<string, unknown>>(),
  rowsRemoved: integer("rows_removed").notNull().default(0),
  filesRemoved: integer("files_removed").notNull().default(0),
});

/**
 * Step 5.07: a signed-in operator, from the `OPERATOR_EMAILS` secret. Its own short session, apart from any team's:
 * the cookie reaches only /api/operator, the token is stored as a SHA-256 hash, and it ends after an hour.
 */
export const operatorSessions = sqliteTable(
  "operator_sessions",
  {
    id: id(),
    /** The operator's verified Google address, lowercased. */
    email: text("email").notNull(),
    tokenHash: text("token_hash").notNull(),
    expiresAt: integer("expires_at").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("operator_sessions_token_hash_idx").on(t.tokenHash),
    index("operator_sessions_expires_idx").on(t.expiresAt),
  ],
);

/**
 * Step 5.07: everything an operator did, from signing in on. Kept apart from a team's `audit_log` (which also gets a
 * line for an action on that team) because some actions have no team, and because this record outlives the team.
 * `subject_team_id` is deliberately not `team_id`: these rows are the operator's, not part of a team's export or
 * deletion. They hold ids and numbers, never a team's content.
 */
export const operatorAudit = sqliteTable(
  "operator_audit",
  {
    id: id(),
    operatorEmail: text("operator_email").notNull(),
    action: text("action").notNull(),
    subjectTeamId: text("subject_team_id"),
    target: text("target"),
    detail: text("detail", { mode: "json" }).$type<Record<string, unknown>>(),
    at: integer("at").notNull(),
  },
  (t) => [
    index("operator_audit_at_idx").on(t.at),
    index("operator_audit_team_idx").on(t.subjectTeamId, t.at),
  ],
);

/**
 * Step 5.08: counts the monitor keeps, one row per name and five-minute bucket (`bucket` is its start, UTC ms). Only
 * server errors so far: one upsert for each 5xx answer, which is rare, so it costs almost nothing. Rows older than a
 * day are deleted by the cron.
 */
export const monitorCounts = sqliteTable(
  "monitor_counts",
  {
    name: text("name").notNull(),
    bucket: integer("bucket").notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.name, t.bucket] })],
);

/** Step 5.08: each alert's state, so an alert is sent when it starts, repeated while it lasts, and closed once. */
export const monitorAlerts = sqliteTable("monitor_alerts", {
  name: text("name", { enum: ALERT_NAMES }).primaryKey(),
  firing: integer("firing", { mode: "boolean" }).notNull().default(false),
  /** When it started firing, or last stopped. */
  since: integer("since").notNull(),
  /** When it was last sent. Null until it is. */
  lastSentAt: integer("last_sent_at"),
  /** What the check measured, in numbers only: "41 errors in 15 minutes". Never a team's content. */
  detail: text("detail").notNull().default(""),
});

/** Step 5.08: the one status note the operator sets for everyone ("we know about X"). One row with id "current". */
export const statusNote = sqliteTable("status_note", {
  id: text("id").primaryKey(),
  message: text("message").notNull(),
  level: text("level", { enum: STATUS_LEVELS }).notNull(),
  updatedAt: integer("updated_at").notNull(),
});
