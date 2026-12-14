# Phase 2 kickoff · what Phase 1 already built

Written by Claude, as the phase file asks, before step 2.01. The repo carried work from before the Nov 16 plan, so
several Phase 2 features exist in part. Each step below is built as "check what exists against Build and Done when,
then fill the gaps", not from scratch. No edit to the guide is proposed; the founder may still want one (last item).

| Step | Already in the repo | Likely gaps |
| --- | --- | --- |
| 2.01 Installable | manifest, icons (maskable, Apple touch), app-shell-only service worker, install card with iPhone steps, CDP installability test | "Update available"; stale manifest description |
| 2.02 Web push | `push.ts` (aes128gcm + VAPID on WebCrypto), `push_subscriptions`, `/api/devices`, push card, quiet hours | test vector, CPU measurement, per-kind settings, cleanup on revoke |
| 2.03 Reminders | `reminders.ts`, reminders table, cron | daily summary, nudges, team timezone |
| 2.04–2.05 Prompts | prompts with versions, fill screen | results |
| 2.06 Attachments | files route, R2 | check against the step |
| 2.07 Search | FTS5 index, search screen | check against the step |
| 2.08 Calendar | tasks calendar screen | availability |
| 2.09 Templates | templates and their screens | playbooks |
| 2.10–2.14 | not started | all |

Found while reading: `templates.ts` schedules with fixed India-time helpers (`istDay`, `addIstDays`). The repo rule is
the team's timezone; step 2.09 moves it onto the timezone helpers.

Proposed guide edit, for the founder to accept or not: none needed for the build order. Gate B (the team using it
every day) is skipped here because only the founder can run it; Phase 2 is built on Phase 1's draft PRs.
