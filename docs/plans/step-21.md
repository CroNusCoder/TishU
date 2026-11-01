# Step 21 plan: task templates

AFK run: written and followed without waiting for approval.

- `routes/templates.ts`: list; admin create, edit, archive; "use" with a project and a start date.
- `apps/worker/src/templates.ts`: creates every task at once with reminders, and tells each person once. The cron run calls `runRepeatingTemplates`.
- Screens from Templates.dc.html, plus a New and Edit form. Templates link on New task.
- Seeds the three templates from the design (local only).
- New migration: `templates` gains `project_id`, `next_run_at`, `created_by`, `archived_at`.
- Tests: repeat scheduling across weeks, months and a year; the IST weekday; no duplicates, even from two runs at once.

Decisions:
- **A repeat's time is when its tasks are due, and they appear a day before.** The design's "Repeats every Friday at 6 PM" for a report due that day only works if the task exists first, and otherwise
  the 3-hour reminder could never fire.
- **A repeat needs a project,** which the guide's "weekday + time" leaves out, because every task must have one. Chosen in the form.
- **Steps from "Use template" are due at 9 PM,** New task's default, because a step has a day but no time.
- **A step's person keeps it only if they can see the project.** Otherwise nobody has it yet, and the screen says how many. They couldn't open it.
- **"Use" follows "Create tasks for others"** in the Who can table, because it hands out tasks. Only admins create and edit, as the guide says.
- **After an outage, no backlog:** a week's tasks more than a day past due aren't created.
- **One alert per person,** however many tasks they got.
- **A template's prompt becomes its current version when used,** not when the template was written.
- **The design's "for every intern" isn't a feature.** Its sample lists one step per person, which is how to set that up here too.
