import {
  addDays,
  DEFAULT_TIME_ZONE,
  DEFAULT_WORKING_DAYS,
  nextWeeklyIn,
  quarterOf,
  slugFromName,
  zonedDay,
  type TaskStatus,
  taskPrefixFromSlug,
  thisWeekIn,
  weekdayOf,
  zonedDateTime,
} from "@tishu/shared";
import { monotonicFactory } from "ulid";
import { insert, literal } from "./bootstrap";
import { SEARCH_BACKFILL } from "./search-backfill";

// Local sample data. Names are fake. `scripts/seed.ts` runs these with `--local` only.

const DAY = 24 * 60 * 60 * 1000;
/** Days of map history the seed saves (step 3.07). */
const HISTORY_DAYS = 14;

// Everything here has the same timestamp, and the app sorts by id, so ids must keep creation order.
const ulid = monotonicFactory();

/**
 * The seeded owner. Locally, "Continue with Google" opens a stand-in for Google (no Google client needed): sign in
 * there with this address.
 */
export const SEED_OWNER_EMAIL = "owner@example.com";

/** Made-up names for the seed. The landing page screenshots use their own, so no real team appears in public. */
export type SeedNames = { team: string; owner: string };
export const DEFAULT_SEED_NAMES: SeedNames = { team: "Kovaan", owner: "Owner" };

export function buildSeed(now: number, names: SeedNames = DEFAULT_SEED_NAMES) {
  const statements = [
    // Every team-owned row cascades from teams, so one delete empties them all.
    "DELETE FROM teams;",
    // Accounts aren't owned by a team. Seeded members link to fresh ones on their first sign-in.
    "DELETE FROM users;",
    "DELETE FROM join_attempts;",
    "DELETE FROM cron_runs;",
    "DELETE FROM search_index;",
  ];

  const teamId = ulid(now);
  const slug = slugFromName(names.team);
  statements.push(
    insert("teams", {
      id: teamId,
      name: names.team,
      slug,
      task_prefix: taskPrefixFromSlug(slug),
      timezone: DEFAULT_TIME_ZONE,
      // Step 5.04: the sample team has more people than the free plan allows, so it's on the Team plan.
      plan: "team",
      changed_at: now,
      members_can_edit_prompts: 1,
      members_can_assign: 0,
      members_can_write_guides: 0,
      // Started a few weeks back, so the cron puts last week's review together (step 3.02).
      created_at: now - 60 * DAY,
    }),
  );

  const addMember = (
    name: string,
    email: string,
    role: "owner" | "admin" | "lead" | "member" | "guest",
    status: "invited" | "active",
    endsOn: number | null,
  ) => {
    const id = ulid(now);
    statements.push(
      insert("members", {
        id,
        team_id: teamId,
        name,
        email,
        role,
        ends_on: endsOn,
        status,
        created_at: now,
      }),
    );
    return id;
  };

  const owner = addMember(names.owner, SEED_OWNER_EMAIL, "owner", "invited", null);
  const lead = addMember("Dev Patel", "dev.patel@example.com", "lead", "active", null);
  const interns = {
    asha: addMember("Asha Rao", "asha.rao@example.com", "member", "active", now + 90 * DAY),
    bilal: addMember("Bilal Khan", "bilal.khan@example.com", "member", "active", now + 90 * DAY),
    chitra: addMember(
      "Chitra Menon",
      "chitra.menon@example.com",
      "member",
      "active",
      now + 60 * DAY,
    ),
  };

  let sort = 0;
  const projectIds: string[] = [];
  const addProject = (
    name: string,
    status: "live" | "building" | "planned",
    parentId: string | null,
    ownerMemberId: string | null = null,
  ) => {
    const id = ulid(now);
    statements.push(
      insert("projects", {
        id,
        team_id: teamId,
        parent_id: parentId,
        name,
        status,
        owner_member_id: ownerMemberId,
        sort: sort++,
        // There since the team started, so the map's history (step 3.07) has them on every past day.
        created_at: now - 60 * DAY,
      }),
    );
    projectIds.push(id);
    return id;
  };

  const kovaanOs = addProject(`${names.team}OS`, "live", null);
  const labs = addProject("Labs", "building", kovaanOs, lead);
  const codingLab = addProject("Coding Lab", "live", labs);
  const electronicsLab = addProject("Electronics Lab", "building", labs);
  const languageLab = addProject("Language Lab", "building", labs);
  addProject("AI & Data Science Lab", "planned", labs);
  addProject("Commerce & Finance Lab", "planned", labs);
  const contestPortal = addProject("Contest portal", "live", kovaanOs);
  const website = addProject("Website & content", "building", kovaanOs);

  const grantAccess = (memberId: string, projectId: string) =>
    statements.push(
      insert("project_access", { team_id: teamId, member_id: memberId, project_id: projectId }),
    );
  grantAccess(lead, codingLab);
  grantAccess(lead, electronicsLab);
  grantAccess(lead, languageLab);
  grantAccess(interns.asha, codingLab);
  grantAccess(interns.bilal, electronicsLab);
  grantAccess(interns.bilal, contestPortal);
  grantAccess(interns.chitra, languageLab);
  grantAccess(interns.chitra, website);

  // Step 2.10: the team's skill list, and the skills on each sample task.
  const skillIds = new Map<string, string>();
  const skill = (name: string) => {
    const found = skillIds.get(name);
    if (found) return found;
    const id = ulid(now);
    skillIds.set(name, id);
    statements.push(
      insert("skills", {
        id,
        team_id: teamId,
        name,
        name_key: name.toLowerCase(),
        created_by: owner,
        created_at: now,
      }),
    );
    return id;
  };

  let taskNumber = 0;
  const addTask = (
    title: string,
    projectId: string,
    assigneeId: string,
    dueAt: number,
    status: TaskStatus = "todo",
    { skills = [], firstTime = true }: { skills?: string[]; firstTime?: boolean } = {},
  ) => {
    const id = ulid(now);
    statements.push(
      insert("tasks", {
        id,
        team_id: teamId,
        number: ++taskNumber,
        project_id: projectId,
        title,
        assignee_id: assigneeId,
        created_by: owner,
        status,
        priority: "normal",
        due_at: dueAt,
        done_at: status === "done" ? now : null,
        accepted_first_time: status === "done" ? (firstTime ? 1 : 0) : null,
        created_at: now,
        updated_at: now,
      }),
      ...skills.map((name) =>
        insert("task_skills", { team_id: teamId, task_id: id, skill_id: skill(name) }),
      ),
    );
    return id;
  };
  addTask("Write the arrays problem set", codingLab, interns.asha, now - DAY, "doing", {
    skills: ["Problem setting", "Python"],
  });
  addTask("Check the sensor kit parts list", electronicsLab, interns.bilal, now + DAY, "todo", {
    skills: ["Electronics"],
  });
  addTask("Record the Tamil lesson audio", languageLab, interns.chitra, now + 3 * DAY, "todo", {
    skills: ["Audio"],
  });
  addTask("Fix the contest timer", contestPortal, interns.bilal, now + 2 * DAY, "doing", {
    skills: ["React"],
  });
  const overview = addTask(
    "Publish the lab overview page",
    website,
    interns.chitra,
    now - 2 * DAY,
    "done",
    {
      skills: ["Writing", "Web pages"],
    },
  );
  // Finished work from the last few weeks, so the skill map has something to show.
  addTask("Write the loops problem set", codingLab, interns.asha, now - 20 * DAY, "done", {
    skills: ["Problem setting", "Python"],
  });
  addTask("Write the strings problem set", codingLab, interns.asha, now - 13 * DAY, "done", {
    skills: ["Problem setting", "Python"],
    firstTime: false,
  });
  const judge = addTask("Test the Python judge", codingLab, interns.asha, now - 9 * DAY, "done", {
    skills: ["Python"],
  });
  addTask("Solder the LED demo board", electronicsLab, interns.bilal, now - 15 * DAY, "done", {
    skills: ["Electronics"],
  });
  addTask("Add the contest sign-up form", contestPortal, interns.bilal, now - 6 * DAY, "done", {
    skills: ["React", "Web pages"],
    firstTime: false,
  });
  addTask("Edit the Hindi lesson audio", languageLab, interns.chitra, now - 11 * DAY, "done", {
    skills: ["Audio"],
  });
  statements.push(`UPDATE teams SET task_seq = ${taskNumber} WHERE id = ${literal(teamId)};`);

  // Step 3.05: two pieces of work approved this team week, for the shipped wall, with a "Nice work" from Dev on Asha's.
  const weekStart = thisWeekIn(DEFAULT_TIME_ZONE, now).start;
  const approve = (taskId: string, memberId: string, note: string, hoursAgo: number) => {
    const at = Math.max(weekStart, now - hoursAgo * 60 * 60 * 1000);
    const submissionId = ulid(now);
    const reviewId = ulid(now);
    statements.push(
      insert("submissions", {
        id: submissionId,
        team_id: teamId,
        task_id: taskId,
        member_id: memberId,
        note_md: note,
        links: "[]",
        round: 1,
        created_at: Math.max(weekStart, at - 60 * 60 * 1000),
      }),
      insert("reviews", {
        id: reviewId,
        team_id: teamId,
        submission_id: submissionId,
        reviewer_id: owner,
        decision: "approved",
        note_md: "",
        created_at: at,
      }),
    );
    return reviewId;
  };
  approve(overview, interns.chitra, "The overview page is live, with the **lab timings**.", 3);
  const judgeReview = approve(
    judge,
    interns.asha,
    "Ran all 40 sample programs through the judge.\nTwo time limits were too tight.",
    2,
  );
  statements.push(
    insert("shipped_reactions", {
      id: ulid(now),
      team_id: teamId,
      review_id: judgeReview,
      member_id: lead,
      created_at: now,
    }),
  );

  // Step 3.05: Asha checked in on each of the last six working days, so her Home shows a streak. Today is left for her.
  const today = zonedDay(now, DEFAULT_TIME_ZONE);
  let day = today;
  for (let posted = 0; posted < 6;) {
    day = addDays(day, -1);
    if (!(DEFAULT_WORKING_DAYS as readonly number[]).includes(weekdayOf(day))) continue;
    statements.push(
      insert("checkins", {
        id: ulid(now),
        team_id: teamId,
        member_id: interns.asha,
        project_id: codingLab,
        day,
        done: "Worked through the Python judge tests.",
        next: "Carry on with the practice set.",
        created_at: zonedDateTime(day, "18:00", DEFAULT_TIME_ZONE),
      }),
    );
    posted += 1;
  }

  const addPrompt = (title: string, tag: string, body: string) => {
    const id = ulid(now);
    statements.push(
      insert("prompts", {
        id,
        team_id: teamId,
        title,
        tag,
        current_version: 1,
        created_at: now,
      }),
      insert("prompt_versions", {
        id: ulid(now),
        team_id: teamId,
        prompt_id: id,
        version: 1,
        body,
        author_id: owner,
        created_at: now,
      }),
    );
  };
  addPrompt(
    "MCQ generator",
    "Content",
    "You are a question setter for first-year engineering students.\n\nCreate {count} multiple-choice questions on {topic}.\n- 4 options each, exactly one correct\n- After each question, give the answer and a one-line explanation\n\nOutput as a numbered list.",
  );
  addPrompt(
    "Code reviewer for student submissions",
    "Coding Lab",
    "Review this {language} solution like a friendly TA. Point out bugs first, then style, then one tip to go further.",
  );

  // A step's third item is its usual person, or "new" for the new person a playbook starts with.
  type SeedStep = [number, string, string, { description?: string; checklist?: string[] }?];
  const addTemplate = (
    title: string,
    steps: SeedStep[],
    repeat?: { weekday: number; time: string; projectId: string },
    playbook?: { role: "member"; projectId: string },
  ) =>
    statements.push(
      insert("templates", {
        id: ulid(now),
        team_id: teamId,
        title,
        steps: JSON.stringify(
          steps.map(([dayOffset, stepTitle, who, extra]) => ({
            dayOffset,
            title: stepTitle,
            ...(who === "new" ? { forNewPerson: true } : { defaultAssigneeId: who }),
            ...extra,
          })),
        ),
        repeat_rule: repeat ? JSON.stringify({ weekday: repeat.weekday, time: repeat.time }) : null,
        project_id: repeat?.projectId ?? playbook?.projectId ?? null,
        playbook_role: playbook?.role ?? null,
        next_run_at: repeat
          ? nextWeeklyIn(now, repeat.weekday, repeat.time, DEFAULT_TIME_ZONE)
          : null,
        created_by: owner,
        created_at: now,
      }),
    );
  addTemplate("New lab content pack", [
    [
      0,
      "Outline the lab’s topics",
      interns.bilal,
      { description: "One line per topic, in the order students meet them." },
    ],
    [
      2,
      "Question bank: 15 problems",
      interns.bilal,
      { checklist: ["5 easy", "5 medium", "5 hard", "Test cases for each"] },
    ],
    [3, "Explainer prompts for each topic", interns.asha],
    [5, "Review everything", owner],
    [6, `Publish to ${names.team}OS`, interns.chitra],
  ]);
  addTemplate(
    "Weekly intern report",
    [
      [0, "Write this week’s summary and next week’s plan", interns.asha],
      [0, "Same for Bilal", interns.bilal],
      [0, "Same for Chitra", interns.chitra],
    ],
    { weekday: 5, time: "18:00", projectId: kovaanOs },
  );
  addTemplate("Contest prep", [
    [0, "Pick 10 questions and test cases", interns.asha],
    [1, "Load questions on staging", interns.chitra],
    [2, "Load test with 300 dummy users", interns.bilal],
    [4, "Final check and go live", owner],
  ]);

  addTemplate(
    "First week: developer intern",
    [
      [
        0,
        "Set up your laptop and the repo",
        "new",
        {
          description:
            "Get the app running locally. Ask in the team chat if you get stuck for more than 30 minutes.",
          checklist: ["Install Node and pnpm", "Clone the repo", "Run the app locally"],
        },
      ],
      [0, "Welcome call with the new intern", lead],
      [1, "Read the Coding Lab guide and try three problems", "new"],
      [2, "First small fix: a typo or a broken link", "new"],
      [3, "Pair on a real task with your lead", "new"],
      [4, "Write what you learned this week", "new"],
    ],
    undefined,
    { role: "member", projectId: codingLab },
  );

  // Two of this quarter's goals (step 3.03): one counted from tasks, one set by hand.
  const quarter = quarterOf(now, DEFAULT_TIME_ZONE);
  const addGoal = (
    title: string,
    fields: {
      why: string;
      owner: string;
      mode: "tasks" | "manual";
      percent?: number;
      status?: string;
    },
    projectIds: string[],
  ) => {
    const id = ulid(now);
    statements.push(
      insert("goals", {
        id,
        team_id: teamId,
        title,
        why_md: fields.why,
        quarter,
        owner_member_id: fields.owner,
        progress_mode: fields.mode,
        manual_percent: fields.percent ?? null,
        status: fields.status ?? "on_track",
        created_by: owner,
        created_at: now,
        updated_at: now,
      }),
      ...projectIds.map((projectId) =>
        insert("goal_projects", { goal_id: id, project_id: projectId, team_id: teamId }),
      ),
    );
  };
  addGoal(
    "Open the Coding Lab to the first 200 students",
    {
      why: "Schools asked for it first, and it proves the lab format for the others.",
      owner: lead,
      mode: "tasks",
    },
    [codingLab],
  );
  addGoal(
    "Run the first public contest",
    { why: "Contests bring students in.", owner, mode: "manual", percent: 30, status: "at_risk" },
    [contestPortal],
  );

  // Decisions (step 3.04): an older one that a newer one replaced, and one for the whole team. All past their 24 hours.
  const addDecision = (fields: {
    title: string;
    decision: string;
    why: string;
    by: string;
    daysAgo: number;
    projectId: string | null;
    supersedes?: string;
  }) => {
    const at = now - fields.daysAgo * DAY;
    const id = ulid(at);
    statements.push(
      insert("decisions", {
        id,
        team_id: teamId,
        project_id: fields.projectId,
        task_id: null,
        title: fields.title,
        decision_md: fields.decision,
        why_md: fields.why,
        decided_by: fields.by,
        decided_on: zonedDay(at, DEFAULT_TIME_ZONE),
        supersedes_id: fields.supersedes ?? null,
        created_by: owner,
        created_at: at,
      }),
    );
    return id;
  };
  addDecision({
    title: "The weekly review goes out on Mondays",
    decision: "The owner publishes last week's review by Monday noon.",
    why: "Everyone starts the week knowing what shipped.",
    by: owner,
    daysAgo: 10,
    projectId: null,
  });
  const saturdays = addDecision({
    title: "Lab sessions run on Saturdays",
    decision: "Coding Lab sessions run every **Saturday** at 10 AM.",
    why: "Most students are free then.",
    by: lead,
    daysAgo: 6,
    projectId: codingLab,
  });
  addDecision({
    title: "Lab sessions move to Sunday mornings",
    decision: "Coding Lab sessions run every **Sunday** at 10 AM.",
    why: "Schools hold Saturday classes this term.",
    by: lead,
    daysAgo: 2,
    projectId: codingLab,
    supersedes: saturdays,
  });

  // Step 3.07: two weeks of map history, so the slider has days on it before the cron has run. Coding Lab was behind
  // a week ago and has caught up since, so "Compare with last week" has something to say.
  for (let back = 1; back <= HISTORY_DAYS; back += 1) {
    const day = zonedDay(now - back * DAY, DEFAULT_TIME_ZONE);
    for (const projectId of projectIds) {
      const behind = projectId === codingLab && back > 7;
      statements.push(
        insert("map_snapshots", {
          team_id: teamId,
          day,
          project_id: projectId,
          open: behind ? 5 : 2,
          overdue: behind ? 3 : 0,
          done: behind ? 1 : 3,
          health: behind ? "amber" : "green",
          reason: JSON.stringify(
            behind ? { kind: "overdue", count: 3 } : { kind: "on_track", open: 2 },
          ),
        }),
      );
    }
  }

  statements.push(...SEARCH_BACKFILL);

  return statements;
}
