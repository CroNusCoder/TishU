import { describe, expect, it } from "vitest";
import {
  ACTIONS,
  onlyOneOwner,
  type Action,
  type Actor,
  can,
  DEFAULT_TEAM_SETTINGS,
  type Resource,
  ROLES,
  type Role,
  startPageFor,
  type TeamSettings,
} from "../src";

// The step 1.07 table, written as cases. Each row is one situation in one cell (action × role) and the answer the
// build guide's table gives. The last test fails if any cell has no case, so a new action or role can't go untested.

const ME = "m-me";
const OTHER = "m-other";
const MINE = "p-own-branch"; // a project in my own branch
const ELSEWHERE = "p-elsewhere"; // a project outside it

type Case = {
  action: Action;
  role: Role;
  resource?: Resource;
  settings?: Partial<TeamSettings>;
  expected: boolean;
  why: string;
};

const all = (
  action: Action,
  expected: Record<Role, boolean>,
  why: string,
  resource?: Resource,
): Case[] => ROLES.map((role) => ({ action, role, resource, expected: expected[role], why }));

const T = true;
const F = false;

const CASES: Case[] = [
  // Manage members: owner yes; admin yes, except owners and admins.
  ...all("manage_members", { owner: T, admin: T, lead: F, member: F, guest: F }, "a member", {
    targetRole: "member",
  }),
  ...all(
    "manage_members",
    { owner: T, admin: T, lead: F, member: F, guest: F },
    "a lead or guest",
    {
      targetRole: "lead",
    },
  ),
  {
    action: "manage_members",
    role: "admin",
    resource: { targetRole: "guest" },
    expected: T,
    why: "a guest",
  },
  {
    action: "manage_members",
    role: "owner",
    resource: { targetRole: "owner" },
    expected: T,
    why: "an owner",
  },
  {
    action: "manage_members",
    role: "owner",
    resource: { targetRole: "admin" },
    expected: T,
    why: "an admin",
  },
  {
    action: "manage_members",
    role: "admin",
    resource: { targetRole: "owner" },
    expected: F,
    why: "an owner",
  },
  {
    action: "manage_members",
    role: "admin",
    resource: { targetRole: "admin" },
    expected: F,
    why: "an admin",
  },

  // Team settings: owner and admin.
  ...all("team_settings", { owner: T, admin: T, lead: F, member: F, guest: F }, "any setting"),

  // See projects: all, all, assigned, assigned, shared ones.
  ...all(
    "see_project",
    { owner: T, admin: T, lead: T, member: T, guest: T },
    "a project given to them",
    {
      projectId: ELSEWHERE,
      assigned: true,
    },
  ),
  ...all(
    "see_project",
    { owner: T, admin: T, lead: F, member: F, guest: F },
    "a project not given to them",
    {
      projectId: ELSEWHERE,
      assigned: false,
    },
  ),
  {
    action: "see_project",
    role: "lead",
    resource: { projectId: MINE, assigned: false },
    expected: T,
    why: "a lead's own branch, even if not given",
  },
  {
    action: "see_project",
    role: "member",
    resource: { projectId: MINE, assigned: false },
    expected: F,
    why: "own branches only count for leads",
  },

  // Create, edit, archive projects: owner, admin, lead under own branches.
  ...all(
    "manage_projects",
    { owner: T, admin: T, lead: T, member: F, guest: F },
    "inside my own branch",
    {
      projectId: MINE,
    },
  ),
  ...all(
    "manage_projects",
    { owner: T, admin: T, lead: F, member: F, guest: F },
    "outside my own branch",
    {
      projectId: ELSEWHERE,
    },
  ),
  ...all(
    "manage_projects",
    { owner: T, admin: T, lead: F, member: F, guest: F },
    "a new top-level project",
    {
      projectId: null,
    },
  ),

  // Create tasks: owner, admin, lead in own branches, member for self (others only with the switch), guest no.
  ...all(
    "create_task",
    { owner: T, admin: T, lead: T, member: F, guest: F },
    "for someone else, own branch",
    {
      projectId: MINE,
      assigneeId: OTHER,
    },
  ),
  ...all(
    "create_task",
    { owner: T, admin: T, lead: F, member: F, guest: F },
    "for someone else, elsewhere",
    {
      projectId: ELSEWHERE,
      assigneeId: OTHER,
    },
  ),
  ...all(
    "create_task",
    { owner: T, admin: T, lead: F, member: T, guest: F },
    "for themselves, elsewhere",
    {
      projectId: ELSEWHERE,
      assigneeId: ME,
    },
  ),
  {
    action: "create_task",
    role: "member",
    resource: { projectId: ELSEWHERE, assigneeId: OTHER },
    settings: { membersCanAssign: true },
    expected: T,
    why: "for someone else with the switch on",
  },
  {
    action: "create_task",
    role: "member",
    resource: { projectId: ELSEWHERE, assigneeId: null },
    expected: F,
    why: "for nobody, with the switch off",
  },
  {
    action: "create_task",
    role: "guest",
    resource: { projectId: MINE, assigneeId: ME },
    settings: { membersCanAssign: true },
    expected: F,
    why: "guests never, whatever the switch",
  },

  // Assign and reassign tasks: owner, admin, lead in own branches.
  ...all("assign_task", { owner: T, admin: T, lead: T, member: F, guest: F }, "in my own branch", {
    projectId: MINE,
  }),
  ...all("assign_task", { owner: T, admin: T, lead: F, member: F, guest: F }, "elsewhere", {
    projectId: ELSEWHERE,
  }),
  {
    action: "assign_task",
    role: "member",
    resource: { projectId: ELSEWHERE },
    settings: { membersCanAssign: true },
    expected: F,
    why: "the switch is only for creating",
  },

  // Edit a task.
  ...all(
    "edit_task",
    { owner: T, admin: T, lead: T, member: F, guest: F },
    "details, someone else's, own branch",
    {
      projectId: MINE,
      createdBy: OTHER,
      assigneeId: OTHER,
      part: "details",
    },
  ),
  ...all(
    "edit_task",
    { owner: T, admin: T, lead: F, member: F, guest: F },
    "details, someone else's, elsewhere",
    {
      projectId: ELSEWHERE,
      createdBy: OTHER,
      assigneeId: OTHER,
      part: "details",
    },
  ),
  ...all(
    "edit_task",
    { owner: T, admin: T, lead: T, member: T, guest: F },
    "details of a task they created",
    {
      projectId: ELSEWHERE,
      createdBy: ME,
      assigneeId: OTHER,
      part: "details",
    },
  ),
  ...all(
    "edit_task",
    { owner: T, admin: T, lead: F, member: F, guest: F },
    "details of a task given to them",
    {
      projectId: ELSEWHERE,
      createdBy: OTHER,
      assigneeId: ME,
      part: "details",
    },
  ),
  ...all(
    "edit_task",
    { owner: T, admin: T, lead: T, member: T, guest: F },
    "status of a task given to them",
    {
      projectId: ELSEWHERE,
      createdBy: OTHER,
      assigneeId: ME,
      part: "status",
    },
  ),
  ...all(
    "edit_task",
    { owner: T, admin: T, lead: T, member: T, guest: F },
    "a checklist tick on their task",
    {
      projectId: ELSEWHERE,
      createdBy: OTHER,
      assigneeId: ME,
      part: "checklist",
    },
  ),
  ...all(
    "edit_task",
    { owner: T, admin: T, lead: F, member: F, guest: F },
    "status of someone else's task",
    {
      projectId: ELSEWHERE,
      createdBy: OTHER,
      assigneeId: OTHER,
      part: "status",
    },
  ),

  // Review submissions: owner, admin, lead in own branches.
  ...all(
    "review_submission",
    { owner: T, admin: T, lead: T, member: F, guest: F },
    "in my own branch",
    {
      projectId: MINE,
    },
  ),
  ...all("review_submission", { owner: T, admin: T, lead: F, member: F, guest: F }, "elsewhere", {
    projectId: ELSEWHERE,
  }),
  // The task's named reviewer may review it too, whatever their role but guest (step 1.13).
  ...all(
    "review_submission",
    { owner: T, admin: T, lead: T, member: T, guest: F },
    "elsewhere, as the named reviewer",
    { projectId: ELSEWHERE, reviewerId: ME },
  ),
  ...all(
    "review_submission",
    { owner: T, admin: T, lead: F, member: F, guest: F },
    "elsewhere, someone else named",
    { projectId: ELSEWHERE, reviewerId: OTHER },
  ),

  // Resolve a blocked check-in: owner, admin, lead in own branches (step 1.14).
  ...all(
    "resolve_blocked",
    { owner: T, admin: T, lead: T, member: F, guest: F },
    "in my own branch",
    {
      projectId: MINE,
    },
  ),
  ...all("resolve_blocked", { owner: T, admin: T, lead: F, member: F, guest: F }, "elsewhere", {
    projectId: ELSEWHERE,
  }),
  // Write and link guides: owner, admin, lead in own branches, member only with the switch.
  ...all("write_guides", { owner: T, admin: T, lead: T, member: F, guest: F }, "in my own branch", {
    projectId: MINE,
  }),
  ...all("write_guides", { owner: T, admin: T, lead: F, member: F, guest: F }, "elsewhere", {
    projectId: ELSEWHERE,
  }),
  {
    action: "write_guides",
    role: "member",
    resource: { projectId: ELSEWHERE },
    settings: { membersCanWriteGuides: true },
    expected: T,
    why: "with the switch on",
  },
  {
    action: "write_guides",
    role: "guest",
    resource: { projectId: MINE },
    settings: { membersCanWriteGuides: true },
    expected: F,
    why: "guests never",
  },

  // Comment, post check-ins: everyone but guests.
  ...all("comment", { owner: T, admin: T, lead: T, member: T, guest: F }, "a comment or check-in"),

  // Read the audit log: owner and admin.
  ...all("read_audit_log", { owner: T, admin: T, lead: F, member: F, guest: F }, "the log"),
  // Step 1.15: the whole tree on the map. Members and guests see only their own part of it.
  ...all("see_whole_map", { owner: T, admin: T, lead: T, member: F, guest: F }, "the map"),

  // Prompts (team setting, default on, used from step 2.04).
  ...all(
    "edit_prompts",
    { owner: T, admin: T, lead: T, member: T, guest: F },
    "with the default settings",
  ),
  {
    action: "edit_prompts",
    role: "member",
    settings: { membersCanEditPrompts: false },
    expected: F,
    why: "with the switch off",
  },
  {
    action: "edit_prompts",
    role: "lead",
    settings: { membersCanEditPrompts: false },
    expected: T,
    why: "the switch is only for members",
  },

  // Away days (step 2.08): everyone but guests sees them; people set their own, owners and admins anyone's.
  ...all("see_availability", { owner: T, admin: T, lead: T, member: T, guest: F }, "the team"),
  ...all("set_availability", { owner: T, admin: T, lead: T, member: T, guest: F }, "their own", {
    memberId: ME,
  }),
  ...all(
    "set_availability",
    { owner: T, admin: T, lead: F, member: F, guest: F },
    "someone else's",
    { memberId: OTHER },
  ),

  // Templates and playbooks (step 2.09).
  ...all("manage_templates", { owner: T, admin: T, lead: T, member: F, guest: F }, "the team"),

  // Skill map (step 2.10).
  ...all("tag_skills", { owner: T, admin: T, lead: T, member: T, guest: F }, "the team"),
  ...all("see_skill_counts", { owner: T, admin: T, lead: T, member: T, guest: F }, "their own", {
    memberId: ME,
  }),
  ...all(
    "see_skill_counts",
    { owner: T, admin: T, lead: T, member: F, guest: F },
    "someone else's",
    { memberId: OTHER },
  ),
  ...all("see_skill_grid", { owner: T, admin: T, lead: T, member: F, guest: F }, "the team"),

  // Certificates and portfolios (step 2.11).
  ...all("issue_certificates", { owner: T, admin: T, lead: F, member: F, guest: F }, "the team"),
  ...all("see_certificates", { owner: T, admin: T, lead: T, member: T, guest: T }, "their own", {
    memberId: ME,
  }),
  ...all(
    "see_certificates",
    { owner: T, admin: T, lead: F, member: F, guest: F },
    "someone else's",
    { memberId: OTHER },
  ),
  ...all("manage_portfolio", { owner: T, admin: T, lead: T, member: T, guest: T }, "their own", {
    memberId: ME,
  }),
  ...all(
    "manage_portfolio",
    { owner: F, admin: F, lead: F, member: F, guest: F },
    "someone else's",
    { memberId: OTHER },
  ),
  ...all("read_handover", { owner: T, admin: T, lead: T, member: T, guest: F }, "their own", {
    memberId: ME,
    memberProjectIds: [],
  }),
  ...all(
    "read_handover",
    { owner: T, admin: T, lead: T, member: F, guest: F },
    "someone in their branch",
    { memberId: OTHER, memberProjectIds: [MINE] },
  ),
  ...all(
    "read_handover",
    { owner: T, admin: T, lead: F, member: F, guest: F },
    "someone outside their branches",
    { memberId: OTHER, memberProjectIds: [ELSEWHERE] },
  ),
  ...all("write_handover", { owner: T, admin: T, lead: T, member: T, guest: F }, "their own", {
    memberId: ME,
  }),
  ...all("write_handover", { owner: T, admin: T, lead: F, member: F, guest: F }, "someone else's", {
    memberId: OTHER,
    memberProjectIds: [MINE],
  }),
  ...all(
    "see_team_library",
    { owner: T, admin: T, lead: T, member: T, guest: F },
    "prompts and team guides",
  ),
  ...all(
    "see_branches_above",
    { owner: T, admin: T, lead: T, member: T, guest: F },
    "the map above their projects",
  ),
  ...all("submit_work", { owner: T, admin: T, lead: T, member: T, guest: F }, "hand in for review"),
  ...all(
    "use_connector",
    { owner: T, admin: T, lead: F, member: F, guest: F },
    "the Claude connector",
  ),
  ...all(
    "see_weekly_review",
    { owner: T, admin: T, lead: T, member: T, guest: F },
    "read a published weekly review",
  ),
  ...all(
    "manage_weekly_review",
    { owner: T, admin: T, lead: F, member: F, guest: F },
    "draft and publish the weekly review",
  ),
  ...all("see_goals", { owner: T, admin: T, lead: T, member: T, guest: F }, "read the goals"),
  ...all("manage_goals", { owner: T, admin: T, lead: F, member: F, guest: F }, "set the goals"),
  ...all("see_decisions", { owner: T, admin: T, lead: T, member: T, guest: F }, "read decisions"),
  ...all(
    "record_decision",
    { owner: T, admin: T, lead: T, member: F, guest: F },
    "in my own branch",
    { projectId: MINE },
  ),
  ...all("record_decision", { owner: T, admin: T, lead: F, member: F, guest: F }, "elsewhere", {
    projectId: ELSEWHERE,
  }),
  ...all("record_decision", { owner: T, admin: T, lead: F, member: F, guest: F }, "for the team", {
    projectId: null,
  }),
  ...all("see_shipped", { owner: T, admin: T, lead: T, member: T, guest: F }, "the shipped wall"),
  ...all(
    "manage_share_links",
    { owner: T, admin: T, lead: T, member: F, guest: F },
    "share links for my own branch",
    { projectId: MINE },
  ),
  ...all(
    "manage_share_links",
    { owner: T, admin: T, lead: F, member: F, guest: F },
    "share links elsewhere",
    { projectId: ELSEWHERE },
  ),
  ...all(
    "submit_to_gallery",
    { owner: T, admin: T, lead: F, member: F, guest: F },
    "sending a template to the public gallery",
  ),
  ...all(
    "manage_hiring",
    { owner: T, admin: T, lead: F, member: F, guest: F },
    "openings, applicants and trials",
  ),
  ...all(
    "see_map_overlays",
    { owner: T, admin: T, lead: T, member: T, guest: F },
    "the map overlays",
  ),
  ...all(
    "see_map_history",
    { owner: T, admin: T, lead: T, member: T, guest: F },
    "past days of the map",
  ),
  ...all("capture", { owner: T, admin: T, lead: T, member: T, guest: F }, "quick capture drafts"),
  ...all("share_view", { owner: T, admin: T, lead: T, member: F, guest: F }, "share a saved view"),
  ...all(
    "edit_view",
    { owner: T, admin: T, lead: T, member: T, guest: T },
    "change their own saved view",
    { memberId: ME },
  ),
  ...all(
    "edit_view",
    { owner: T, admin: T, lead: F, member: F, guest: F },
    "change someone else's shared view",
    { memberId: "someone-else" },
  ),
  ...all("use_ai", { owner: T, admin: T, lead: T, member: T, guest: F }, "use AI features"),
  ...all(
    "see_ai_usage",
    { owner: T, admin: T, lead: F, member: F, guest: F },
    "see AI usage and budget",
  ),
  ...all(
    "manage_ai",
    { owner: T, admin: F, lead: F, member: F, guest: F },
    "turn AI on and set its budget",
  ),
  ...all(
    "see_guide_gaps",
    { owner: T, admin: T, lead: T, member: F, guest: F },
    "see a guide's unanswered questions",
  ),
  ...all(
    "see_risk",
    { owner: T, admin: T, lead: T, member: F, guest: F },
    "risk in my own branch",
    {
      projectId: MINE,
    },
  ),
  ...all("see_risk", { owner: T, admin: T, lead: F, member: F, guest: F }, "risk elsewhere", {
    projectId: ELSEWHERE,
  }),
  ...all(
    "manage_updates",
    { owner: T, admin: T, lead: F, member: F, guest: F },
    "draft and keep monthly updates",
  ),
  ...all(
    "transfer_ownership",
    { owner: T, admin: F, lead: F, member: F, guest: F },
    "hand the team to another member",
  ),
  ...all(
    "see_usage",
    { owner: T, admin: F, lead: F, member: F, guest: F },
    "see the plan, its limits and what is used",
  ),
  ...all(
    "manage_billing",
    { owner: T, admin: F, lead: F, member: F, guest: F },
    "pay for a plan and manage billing",
  ),
  ...all(
    "export_team",
    { owner: T, admin: F, lead: F, member: F, guest: F },
    "export the whole team",
  ),
  ...all("delete_team", { owner: T, admin: F, lead: F, member: F, guest: F }, "delete the team"),
  ...all(
    "erase_member",
    { owner: T, admin: F, lead: F, member: F, guest: F },
    "remove a former member's personal details",
  ),
  ...all(
    "export_own_data",
    { owner: T, admin: T, lead: T, member: T, guest: T },
    "download my own data",
  ),
  ...all(
    "see_setup_checklist",
    { owner: T, admin: T, lead: F, member: F, guest: F },
    "see the new team's setup checklist",
  ),
];

function actor(role: Role, settings: Partial<TeamSettings> = {}): Actor {
  return {
    id: ME,
    role,
    settings: { ...DEFAULT_TEAM_SETTINGS, ...settings },
    ownBranchIds: [MINE],
  };
}

describe("can()", () => {
  it.each(CASES.map((c) => [`${c.action} · ${c.role} · ${c.why}`, c] as const))(
    "%s",
    (_name, c) => {
      expect(can(actor(c.role, c.settings), c.action, c.resource)).toBe(c.expected);
    },
  );

  it("has a case for every cell of the table", () => {
    const missing = ACTIONS.flatMap((action) =>
      ROLES.filter((role) => !CASES.some((c) => c.action === action && c.role === role)).map(
        (role) => `${action} · ${role}`,
      ),
    );
    expect(missing).toEqual([]);
  });

  it("starts with the guide's defaults: members can't assign or write guides, but can edit prompts", () => {
    expect(DEFAULT_TEAM_SETTINGS).toEqual({
      membersCanAssign: false,
      membersCanWriteGuides: false,
      membersCanEditPrompts: true,
    });
  });

  it("refuses everything that changes something to a guest, whatever the switches say", () => {
    const guest = actor("guest", {
      membersCanAssign: true,
      membersCanWriteGuides: true,
      membersCanEditPrompts: true,
    });
    // Step 5.06: a guest may download the data kept about them; that reads, it changes nothing.
    const changes = ACTIONS.filter((a) => a !== "see_project" && a !== "export_own_data");
    for (const action of changes) {
      expect(
        can(guest, action, { projectId: MINE, assigneeId: ME, createdBy: ME, part: "status" }),
      ).toBe(false);
    }
  });
});

describe("startPageFor", () => {
  it("opens the map for people who look after branches, and their day for everyone else", () => {
    expect(startPageFor(actor("owner"))).toBe("/map");
    expect(startPageFor(actor("admin"))).toBe("/map");
    expect(startPageFor(actor("lead"))).toBe("/map");
    expect(startPageFor(actor("member"))).toBe("/");
    expect(startPageFor(actor("guest"))).toBe("/");
  });
});

describe("onlyOneOwner", () => {
  const owner = (status: string) => ({ role: "owner" as const, status });
  it("warns with one live owner, counting invited ones", () => {
    expect(onlyOneOwner([owner("active"), { role: "admin", status: "active" }])).toBe(true);
    expect(onlyOneOwner([owner("active"), owner("invited")])).toBe(false);
  });
  it("doesn't count revoked or ended owners", () => {
    expect(onlyOneOwner([owner("active"), owner("revoked"), owner("ended")])).toBe(true);
  });
});
