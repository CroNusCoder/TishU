# Step 10 plan: tasks API

AFK run: written and followed without waiting for approval.

- `packages/shared`: `tasks.ts` (schemas moved from `team.ts`, extended), `mentions.ts` (`parseMentions`, `findMentionIds`),
  and IST helpers in `dates.ts` (`startOfIstDay`, `addIstDays`, `dueBucket`).
- `routes/tasks.ts`: create with details, priority, deadline, prompt version and checklist; list with `scope`, `status`,
  `projectId` (includes everything under it) and `dueBefore`; a full detail read; update; archive; checklist add, change,
  delete; comments with @mentions saved in `mentions`.
- `routes/home.ts`: `GET /api/home` with overdue, today and this week for the signed-in member.
- Every write updates `teams.changed_at`, including check-ins, which didn't.
- Tests: permissions, IST boundaries (due 23:30 IST belongs to that day), mention parsing, cross-team and cross-project.

Decisions:
- **"This week" is the next 7 IST days after today.** Main.dc.html is dated Sat 31 Oct and lists Mon 2 Nov and Wed 4 Nov
  under "Later this week", so it can't mean "until Sunday".
- **Home holds your own tasks,** as the guide says ("for the signed-in member"). The sample data in Main.dc.html shows
  several people's tasks, so the design and guide differ here; the Tasks screen's "Everyone" covers the team view.
- **Who can change what.** The plan only covers "mark own tasks done". Status and checklist: the assignee, the creator or an
  admin. Title, details, deadline, priority, project, assignee and archive: the creator or an admin. So an intern can't
  move their own deadline. Reassigning to someone else still needs "Create tasks for others".
- **@mentions match only people who can see the task's project,** because anyone else would get a link they can't open.
  A unique first name also matches (`@Asha` for Asha Rao).
- **A project path hides what the member can't see,** the same rule as the Step 09 tree.
- Allowed projects are passed to SQL through `json_each`, because D1 allows 100 bound parameters per statement.
