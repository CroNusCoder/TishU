import { DEFAULT_TIME_ZONE, nextWeeklyAt, slugFromName, taskPrefixFromSlug } from "@tishu/shared";
import { monotonicFactory } from "ulid";
import { adminCodeStatements, insert, literal } from "./bootstrap";
import { SEARCH_BACKFILL } from "./search-backfill";

// Local sample data. Names are fake. `scripts/seed.ts` runs these with `--local` only.

const DAY = 24 * 60 * 60 * 1000;

// Everything here has the same timestamp, and the app sorts by id, so ids must keep creation order.
const ulid = monotonicFactory();

export const SEED_TEAM_CODE = "KOVAAN-4821";

export async function buildSeed(now: number, pepper: string) {
  const statements = [
    // Every team-owned row cascades from teams, so one delete empties them all.
    "DELETE FROM teams;",
    "DELETE FROM join_attempts;",
    "DELETE FROM cron_runs;",
    "DELETE FROM search_index;",
  ];

  const teamId = ulid(now);
  const slug = slugFromName("Kovaan");
  statements.push(
    insert("teams", {
      id: teamId,
      name: "Kovaan",
      slug,
      task_prefix: taskPrefixFromSlug(slug),
      timezone: DEFAULT_TIME_ZONE,
      team_code: SEED_TEAM_CODE,
      changed_at: now,
      interns_can_edit_prompts: 1,
      interns_can_assign: 0,
      created_at: now,
    }),
  );

  const addMember = (
    name: string,
    email: string,
    role: "admin" | "member" | "intern",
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

  const owner = addMember("Owner", "owner@example.com", "admin", "invited", null);
  // The lead. Roles arrive in step 1.05; until then a lead is a member.
  const lead = addMember("Dev Patel", "dev.patel@example.com", "member", "active", null);
  const interns = {
    asha: addMember("Asha Rao", "asha.rao@example.com", "intern", "active", now + 90 * DAY),
    bilal: addMember("Bilal Khan", "bilal.khan@example.com", "intern", "active", now + 90 * DAY),
    chitra: addMember(
      "Chitra Menon",
      "chitra.menon@example.com",
      "intern",
      "active",
      now + 60 * DAY,
    ),
  };

  // Join locally as the owner with this code. Step 07 removed the dev sign-in.
  const adminCode = await adminCodeStatements({ teamId, adminId: owner }, pepper, now);
  statements.push(...adminCode.statements);

  let sort = 0;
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
        created_at: now,
      }),
    );
    return id;
  };

  const kovaanOs = addProject("KovaanOS", "live", null);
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

  let taskNumber = 0;
  const addTask = (
    title: string,
    projectId: string,
    assigneeId: string,
    dueAt: number,
    status: "todo" | "doing" | "done" = "todo",
  ) =>
    statements.push(
      insert("tasks", {
        id: ulid(now),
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
        created_at: now,
        updated_at: now,
      }),
    );
  addTask("Write the arrays problem set", codingLab, interns.asha, now - DAY, "doing");
  addTask("Check the sensor kit parts list", electronicsLab, interns.bilal, now + DAY);
  addTask("Record the Tamil lesson audio", languageLab, interns.chitra, now + 3 * DAY);
  addTask("Fix the contest timer", contestPortal, interns.bilal, now + 2 * DAY, "doing");
  addTask("Publish the lab overview page", website, interns.chitra, now - 2 * DAY, "done");
  statements.push(`UPDATE teams SET task_seq = ${taskNumber} WHERE id = ${literal(teamId)};`);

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

  const addTemplate = (
    title: string,
    steps: [number, string, string][],
    repeat?: { weekday: number; time: string; projectId: string },
  ) =>
    statements.push(
      insert("templates", {
        id: ulid(now),
        team_id: teamId,
        title,
        steps: JSON.stringify(
          steps.map(([dayOffset, stepTitle, defaultAssigneeId]) => ({
            dayOffset,
            title: stepTitle,
            defaultAssigneeId,
          })),
        ),
        repeat_rule: repeat ? JSON.stringify({ weekday: repeat.weekday, time: repeat.time }) : null,
        project_id: repeat?.projectId ?? null,
        next_run_at: repeat ? nextWeeklyAt(now, repeat.weekday, repeat.time) : null,
        created_by: owner,
        created_at: now,
      }),
    );
  addTemplate("New lab content pack", [
    [0, "Outline the lab’s topics", interns.bilal],
    [2, "Question bank: 15 problems", interns.bilal],
    [3, "Explainer prompts for each topic", interns.asha],
    [5, "Review everything", owner],
    [6, "Publish to KovaanOS", interns.chitra],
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

  statements.push(...SEARCH_BACKFILL);

  return { statements, adminCode: adminCode.memberCode, teamCode: SEED_TEAM_CODE };
}
