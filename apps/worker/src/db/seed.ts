import { monotonicFactory } from "ulid";
import { adminCodeStatements, insert } from "./bootstrap";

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
  ];

  const teamId = ulid(now);
  statements.push(
    insert("teams", {
      id: teamId,
      name: "Kovaan",
      team_code: SEED_TEAM_CODE,
      changed_at: now,
      interns_can_edit_prompts: 1,
      interns_can_assign: 0,
      created_at: now,
    }),
  );

  const addMember = (
    name: string,
    role: "admin" | "intern",
    status: "invited" | "active",
    endsOn: number | null,
  ) => {
    const id = ulid(now);
    statements.push(
      insert("members", {
        id,
        team_id: teamId,
        name,
        email: null,
        role,
        ends_on: endsOn,
        status,
        created_at: now,
      }),
    );
    return id;
  };

  const owner = addMember("Owner", "admin", "invited", null);
  const interns = {
    asha: addMember("Asha Rao", "intern", "active", now + 90 * DAY),
    bilal: addMember("Bilal Khan", "intern", "active", now + 90 * DAY),
    chitra: addMember("Chitra Menon", "intern", "active", now + 60 * DAY),
  };

  // Join locally as the owner with this code. Step 07 removed the dev sign-in.
  const adminCode = await adminCodeStatements({ teamId, adminId: owner }, pepper, now);
  statements.push(...adminCode.statements);

  let sort = 0;
  const addProject = (
    name: string,
    status: "live" | "building" | "planned",
    parentId: string | null,
  ) => {
    const id = ulid(now);
    statements.push(
      insert("projects", {
        id,
        team_id: teamId,
        parent_id: parentId,
        name,
        status,
        sort: sort++,
        created_at: now,
      }),
    );
    return id;
  };

  const kovaanOs = addProject("KovaanOS", "live", null);
  const labs = addProject("Labs", "building", kovaanOs);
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
  grantAccess(interns.asha, codingLab);
  grantAccess(interns.bilal, electronicsLab);
  grantAccess(interns.bilal, contestPortal);
  grantAccess(interns.chitra, languageLab);
  grantAccess(interns.chitra, website);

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

  return { statements, adminCode: adminCode.memberCode, teamCode: SEED_TEAM_CODE };
}
