# Step 17 plan: scheduled reminders

AFK run: written and followed without waiting for approval.

- `apps/worker/src/reminders.ts`: creating a task, or changing its deadline, assignee, status or reminder choices, rewrites its `reminders` rows in
  the same batch: 3 hours before, and at the deadline if not done.
- `apps/worker/src/cron.ts`: one trigger every 5 minutes. Sends due reminders and marks them sent; 9 AM summary at 03:30 UTC; 7 PM nudge at 13:30 UTC;
  `endInternships()` once per IST day; saves the run time in `cron_runs`.
- Each run alerts at most 15 people. Anything over stays due, and the next run continues.
- `GET /api/team/health`, and a warning on the admin dashboard when the last run is over 15 minutes old.
- `pnpm cron` triggers it locally, through `wrangler dev --test-scheduled`.
- Tests: `runCron` takes the time as an argument, so all three windows run on a fake clock.

Beyond the guide, because the designs need them and they control what this step sends:
- Team.dc.html's toggles (daily summary, task done, overdue), and quiet hours, which §7 makes per-person, through `PATCH /api/me/preferences`.
- NewTask.dc.html's toggles (when assigned, 3 hours before, at the deadline), stored on the task.
- New migration with those columns, `member_codes.warned_at`, and an index for finding who has had today's summary.

Decisions:
- **The deadline toggle defaults on, though NewTask.dc.html shows it off.** §7 says a missed deadline always alerts, so the plan wins.
- **The unused-code warning checks every run, not once a day as the guide says.** §7 says "6 hours before it expires", which a daily check can miss by up to a day.
  It costs a handful of rows per run.
- **Nobody gets a summary of nothing,** though §7 says "Everyone". A daily push saying nothing is due teaches people to ignore pushes. The summary is each person's own tasks, where
  the design's sample names several people.
- **The summary and nudge run up to 3 hours late** if the cron was down, and not after that. "Who's had it" comes from the inbox itself, so a run stopped by its budget just continues.
- **A reminder is marked sent before it goes out.** A crash loses one reminder, rather than repeating it every 5 minutes.
- **Quiet hours hold back the push and not the inbox,** with a follow-up row at the end of quiet hours. It's dropped if the task got done overnight.
