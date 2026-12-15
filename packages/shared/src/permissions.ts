import { z } from "zod";
import type { Role } from "./members";

/**
 * Fixed decision 3: one function decides every permission, for the API and for the UI. The rules are the table in
 * step 1.07 of the build guide, written once below as data. `test/permissions.test.ts` checks every cell.
 *
 * "Own branches" are the projects where the person is `owner_member_id`, and everything under them. Which projects
 * those are is worked out on the server (`loadOwnBranchIds`) and passed in as `ownBranchIds`.
 */

export const ACTIONS = [
  "manage_members",
  "team_settings",
  "see_project",
  "see_whole_map",
  "manage_projects",
  "create_task",
  "assign_task",
  "edit_task",
  "review_submission",
  "resolve_blocked",
  "write_guides",
  "comment",
  "read_audit_log",
  "edit_prompts",
  "see_availability",
  "set_availability",
  "manage_templates",
  "tag_skills",
  "see_skill_counts",
  "see_skill_grid",
  "issue_certificates",
  "see_certificates",
  "manage_portfolio",
  "read_handover",
  "write_handover",
  "see_team_library",
  "see_branches_above",
  "submit_work",
  "use_connector",
  "see_weekly_review",
  "manage_weekly_review",
  "see_goals",
  "manage_goals",
  "see_decisions",
  "record_decision",
  "see_shipped",
  "see_map_overlays",
  "see_map_history",
  "capture",
  "share_view",
  "edit_view",
  "use_ai",
  "see_ai_usage",
  "manage_ai",
  "see_guide_gaps",
  "see_risk",
  "manage_updates",
  "transfer_ownership",
  "see_setup_checklist",
  "see_usage",
  "manage_billing",
  "export_team",
  "delete_team",
  "erase_member",
  "export_own_data",
  "manage_share_links",
  "submit_to_gallery",
  "manage_hiring",
] as const;
export type Action = (typeof ACTIONS)[number];

/** The owner's and admins' switches for the member role. */
export const teamSettingsSchema = z.object({
  /** Members may create tasks for other people, not only for themselves. */
  membersCanAssign: z.boolean(),
  /** Members may write and link guides. */
  membersCanWriteGuides: z.boolean(),
  /** Members may add and edit prompts. */
  membersCanEditPrompts: z.boolean(),
});
export type TeamSettings = z.infer<typeof teamSettingsSchema>;

export const DEFAULT_TEAM_SETTINGS: TeamSettings = {
  membersCanAssign: false,
  membersCanWriteGuides: false,
  membersCanEditPrompts: true,
};

/** Who is asking: their member id and role, their team's switches, and the projects in their own branches. */
export interface Actor {
  id: string;
  role: Role;
  settings: TeamSettings;
  ownBranchIds: readonly string[];
}

/**
 * What they are asking about. Each action reads only the fields it needs:
 * - `projectId`: the project the thing is in. For a new project, its parent; for a task, its project.
 * - `assigned`: whether the project is one they were given (or is under one). Only `see_project` reads it.
 * - `targetRole`: the role of the member being managed, or the role being given.
 * - `assigneeId` and `createdBy`: the task's, or for a new task the person it is for.
 * - `part`: which part of a task changes. `status` and `checklist` are ticks; `details` is everything else.
 */
export interface Resource {
  projectId?: string | null;
  assigned?: boolean;
  targetRole?: Role;
  assigneeId?: string | null;
  createdBy?: string | null;
  /** The task's named reviewer (step 1.13). */
  reviewerId?: string | null;
  part?: "details" | "status" | "checklist";
  /** The member whose away days are being set (step 2.08), or whose handover note it is (step 2.12). */
  memberId?: string | null;
  /** Step 2.12: the projects that member works in or owns, so the leads above them can read their handover. */
  memberProjectIds?: readonly string[];
}

type Rule = (actor: Actor, resource: Resource) => boolean;

const yes: Rule = () => true;
const no: Rule = () => false;
const inOwnBranch: Rule = (actor, { projectId }) =>
  projectId != null && actor.ownBranchIds.includes(projectId);
const assignedToThem: Rule = (actor, { assigneeId }) =>
  assigneeId != null && assigneeId === actor.id;
const namedReviewer: Rule = (actor, { reviewerId }) =>
  reviewerId != null && reviewerId === actor.id;
const themselves: Rule = (actor, { memberId }) => memberId != null && memberId === actor.id;
/** A lead in charge of any project the member works in or owns. */
const leadsThem: Rule = (actor, { memberProjectIds }) =>
  memberProjectIds !== undefined && memberProjectIds.some((id) => actor.ownBranchIds.includes(id));
const ticks: Rule = (_actor, { part }) => part === "status" || part === "checklist";

/** The step 1.07 table. A row per action, a cell per role. */
export const PERMISSIONS: Record<Action, Record<Role, Rule>> = {
  // Owners manage anyone; admins manage leads, members and guests.
  manage_members: {
    owner: yes,
    admin: (_a, { targetRole }) => targetRole !== "owner" && targetRole !== "admin",
    lead: no,
    member: no,
    guest: no,
  },
  team_settings: { owner: yes, admin: yes, lead: no, member: no, guest: no },
  // Guests see the projects shared with them, read-only: every action below that changes something says no.
  see_project: {
    owner: yes,
    admin: yes,
    lead: (a, r) => r.assigned === true || inOwnBranch(a, r),
    member: (_a, { assigned }) => assigned === true,
    guest: (_a, { assigned }) => assigned === true,
  },
  // The whole project tree on the map (step 1.15). Members see their own projects and the branches above them;
  // guests only their own projects.
  see_whole_map: { owner: yes, admin: yes, lead: yes, member: no, guest: no },
  manage_projects: { owner: yes, admin: yes, lead: inOwnBranch, member: no, guest: no },
  create_task: {
    owner: yes,
    admin: yes,
    lead: inOwnBranch,
    member: (a, r) => assignedToThem(a, r) || a.settings.membersCanAssign,
    guest: no,
  },
  assign_task: { owner: yes, admin: yes, lead: inOwnBranch, member: no, guest: no },
  // Anyone below admin may tick status and checklist on a task given to them; a lead edits anything in their own
  // branches; a member edits what they created.
  edit_task: {
    owner: yes,
    admin: yes,
    lead: (a, r) =>
      inOwnBranch(a, r) || r.createdBy === a.id || (assignedToThem(a, r) && ticks(a, r)),
    member: (a, r) => r.createdBy === a.id || (assignedToThem(a, r) && ticks(a, r)),
    guest: no,
  },
  // The task's named reviewer may review it, whatever their role but guest (step 1.13).
  review_submission: {
    owner: yes,
    admin: yes,
    lead: (a, r) => inOwnBranch(a, r) || namedReviewer(a, r),
    member: namedReviewer,
    guest: no,
  },
  // A blocked check-in is flagged for owners, admins and the lead of that branch, and they may mark it resolved (1.14).
  resolve_blocked: { owner: yes, admin: yes, lead: inOwnBranch, member: no, guest: no },
  write_guides: {
    owner: yes,
    admin: yes,
    lead: inOwnBranch,
    member: (a) => a.settings.membersCanWriteGuides,
    guest: no,
  },
  comment: { owner: yes, admin: yes, lead: yes, member: yes, guest: no },
  read_audit_log: { owner: yes, admin: yes, lead: no, member: no, guest: no },
  edit_prompts: {
    owner: yes,
    admin: yes,
    lead: yes,
    member: (a) => a.settings.membersCanEditPrompts,
    guest: no,
  },
  // Away days (step 2.08). The team sees who is away, so work isn't given to someone who can't do it; guests are
  // outside the team's day-to-day. Everyone sets their own; owners and admins can set anyone's.
  see_availability: { owner: yes, admin: yes, lead: yes, member: yes, guest: no },
  set_availability: { owner: yes, admin: yes, lead: themselves, member: themselves, guest: no },
  // Step 2.09: owners, admins and leads write templates and playbooks.
  manage_templates: { owner: yes, admin: yes, lead: yes, member: no, guest: no },
  // Skill map (step 2.10). Everyone but guests picks skills for the tasks they may edit. A person's counts are for
  // themselves and for the people who hand out work; other members see only which skills are top.
  tag_skills: { owner: yes, admin: yes, lead: yes, member: yes, guest: no },
  see_skill_counts: { owner: yes, admin: yes, lead: yes, member: themselves, guest: no },
  see_skill_grid: { owner: yes, admin: yes, lead: yes, member: no, guest: no },
  // Certificates and letters (step 2.11) speak for the team, so owners and admins issue, revoke and hide them. Each
  // person sees their own; a portfolio is theirs alone to turn on or off.
  issue_certificates: { owner: yes, admin: yes, lead: no, member: no, guest: no },
  see_certificates: {
    owner: yes,
    admin: yes,
    lead: themselves,
    member: themselves,
    guest: themselves,
  },
  manage_portfolio: {
    owner: themselves,
    admin: themselves,
    lead: themselves,
    member: themselves,
    guest: themselves,
  },
  // Handover on exit (step 2.12). The note is the leaving person's to write; owners and admins may fill it in for
  // them. Owners, admins and the leads of their branches read it. Guests hold no team work, so have no handover.
  read_handover: {
    owner: yes,
    admin: yes,
    lead: (a, r) => themselves(a, r) || leadsThem(a, r),
    member: themselves,
    guest: no,
  },
  write_handover: { owner: yes, admin: yes, lead: themselves, member: themselves, guest: no },
  // Gate C: guest rules that were written inline. Guests see only what they're given (fixed decision 7): no team-wide
  // prompts or guides, no branches above their projects, and they don't hand work in for review.
  see_team_library: { owner: yes, admin: yes, lead: yes, member: yes, guest: no },
  see_branches_above: { owner: yes, admin: yes, lead: yes, member: yes, guest: no },
  submit_work: { owner: yes, admin: yes, lead: yes, member: yes, guest: no },
  // The Claude connector (step 3.01) is for owners and admins until step 6.06 (fixed decision 11): approving it,
  // every tool call made with it, and the team's list of connected apps.
  use_connector: { owner: yes, admin: yes, lead: no, member: no, guest: no },
  // The weekly review (step 3.02): the whole team reads a published one, each person only the projects they see.
  // Owners and admins see the draft, write its notes and publish it. Guests are outside the team's rhythm.
  see_weekly_review: { owner: yes, admin: yes, lead: yes, member: yes, guest: no },
  manage_weekly_review: { owner: yes, admin: yes, lead: no, member: no, guest: no },
  // Goals (step 3.03): the quarter's few goals are the team's, so everyone in it reads them; owners and admins set them.
  see_goals: { owner: yes, admin: yes, lead: yes, member: yes, guest: no },
  manage_goals: { owner: yes, admin: yes, lead: no, member: no, guest: no },
  // The decision log (step 3.04): read by project access, like the work it's about. Owners and admins record
  // decisions anywhere, team-wide ones included; leads in their own branches. Guests are outside the team.
  see_decisions: { owner: yes, admin: yes, lead: yes, member: yes, guest: no },
  record_decision: { owner: yes, admin: yes, lead: inOwnBranch, member: no, guest: no },
  // The shipped wall (step 3.05): approved work by project access, and one reaction each. Guests are outside the team.
  see_shipped: { owner: yes, admin: yes, lead: yes, member: yes, guest: no },
  // Map overlays (step 3.06): guides, end dates, workload and goals for the projects you see. Guests are outside the team.
  see_map_overlays: { owner: yes, admin: yes, lead: yes, member: yes, guest: no },
  // Map history (step 3.07): past days of the map you see today. Guests only see today's.
  see_map_history: { owner: yes, admin: yes, lead: yes, member: yes, guest: no },
  // Quick capture (step 3.09): private drafts on your own Captured list. Guests only work on what they're given.
  capture: { owner: yes, admin: yes, lead: yes, member: yes, guest: no },
  // Step 3.10: anyone can save a view of Tasks for themselves; owners, admins and leads can share one with the team.
  share_view: { owner: yes, admin: yes, lead: yes, member: no, guest: no },
  // Changing or deleting a saved view: your own, and owners and admins can tidy any view shared with the team.
  edit_view: { owner: yes, admin: yes, lead: themselves, member: themselves, guest: themselves },
  // Step 4.01: AI features are for the team's own people, not guests, and only once the owner turns AI on. Owners and
  // admins see what it costs; only the owner, who answers for the spending, turns it on or changes the budget.
  use_ai: { owner: yes, admin: yes, lead: yes, member: yes, guest: no },
  see_ai_usage: { owner: yes, admin: yes, lead: no, member: no, guest: no },
  manage_ai: { owner: yes, admin: no, lead: no, member: no, guest: no },
  // Step 4.06: the questions a guide couldn't answer, so it can be fixed. Only on tasks the person can see.
  see_guide_gaps: { owner: yes, admin: yes, lead: yes, member: no, guest: no },
  // Step 4.07: the risk radar. Owners and admins see the whole team; a lead sees the branches they lead.
  see_risk: { owner: yes, admin: yes, lead: inOwnBranch, member: no, guest: no },
  // Step 4.08: monthly updates for the team, a mentor or investors. Drafts speak for the whole team, so only owners
  // and admins see or write them.
  manage_updates: { owner: yes, admin: yes, lead: no, member: no, guest: no },
  // Step 5.01: only an owner hands the team to someone else; they stay on as an admin.
  transfer_ownership: { owner: yes, admin: no, lead: no, member: no, guest: no },
  // Step 5.04: the Usage page, which leads to paying.
  see_usage: { owner: yes, admin: no, lead: no, member: no, guest: no },
  manage_billing: { owner: yes, admin: no, lead: no, member: no, guest: no },
  // Step 5.06: the whole team's data, its deletion and a former member's erasure are the owner's to decide.
  export_team: { owner: yes, admin: no, lead: no, member: no, guest: no },
  delete_team: { owner: yes, admin: no, lead: no, member: no, guest: no },
  erase_member: { owner: yes, admin: no, lead: no, member: no, guest: no },
  // Everyone may download what they wrote and what is recorded about them.
  export_own_data: { owner: yes, admin: yes, lead: yes, member: yes, guest: yes },
  // Step 5.10: a read-only link to a branch, for people outside the team. Owners and admins anywhere; a lead for their
  // own branches. Revoking follows the same rule.
  manage_share_links: { owner: yes, admin: yes, lead: inOwnBranch, member: no, guest: no },
  // Step 5.11: sending a template to the public gallery speaks for the whole team.
  submit_to_gallery: { owner: yes, admin: yes, lead: no, member: no, guest: no },
  // Step 5.12: openings, applicants, trials, accepting and declining.
  manage_hiring: { owner: yes, admin: yes, lead: no, member: no, guest: no },
  // Step 5.01: the new team's setup checklist is for the people who set the team up.
  see_setup_checklist: { owner: yes, admin: yes, lead: no, member: no, guest: no },
};

/** Whether `actor` may do `action` to `resource`. */
export function can(actor: Actor, action: Action, resource: Resource = {}): boolean {
  return PERMISSIONS[action][actor.role](actor, resource);
}

/**
 * Where the app opens (step 1.15): people who see the whole map look after branches, so they start there; everyone
 * else starts on their own day. A starting page, not a gate: anyone may open either.
 */
export const startPageFor = (actor: Actor): "/map" | "/" =>
  can(actor, "see_whole_map") ? "/map" : "/";

/**
 * Whether they can create a task somewhere, for showing a "New task" button before a project is chosen: owners and
 * admins anywhere, a lead who has an own branch, a member for themselves.
 */
export const canCreateSomeTask = (actor: Actor) =>
  can(actor, "create_task", { projectId: actor.ownBranchIds[0] ?? null, assigneeId: actor.id });
