# Step 14 plan: inbox

AFK run: written and followed without waiting for approval.

- `apps/worker/src/notify.ts`: `notify()` writes the rows and updates `changed_at`, so the bell refreshes through the next poll. It
  never notifies the person who acted, and it drops duplicates.
- Called for every "Right away" row in tech-plan §7: task assigned, @mention, comment, task started or done, check-in blocked, member
  joined. Everyone notified about a task must still be able to see it.
- `routes/notifications.ts`: `GET /api/notifications` grouped by IST day, with an `all`, `deadlines` or `updates` filter; `GET
  /api/notifications/unread`; mark one or all read.
- Screen from Notifications.dc.html, and a bell with a badge on Home.

Decisions:
- **Someone mentioned on a task they're also assigned gets one notification, the mention,** not a second for the comment.
- **A notification failure doesn't fail the action.** The task or comment is already saved, so `notify()` logs and carries on.
- **Tasks and comments notify after they save, not in the same batch.** Each insert is its own statement, because a multi-row insert for 15
  people would pass D1's limit of 100 bound parameters.
- **"Was added" from the design's sample isn't sent.** It isn't in §7, which has "Member joined" instead.
- **Filters:** Deadlines holds reminders, missed deadlines, the daily summary and the check-in nudge. Everything else is Updates.
- The "Push is on" line arrives with push in Step 16.
