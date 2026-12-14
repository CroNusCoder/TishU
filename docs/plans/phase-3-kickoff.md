# Phase 3 kickoff · what Phases 1–2 already built

Written by Claude, as the phase file asks. Unlike Phase 2, nothing in Phase 3 existed before: no weekly review, goals,
decisions, shipped wall, streaks, overlays, snapshots, Durable Objects, capture, palette or saved views. Each step is
built from scratch on what Phases 1–2 made.

| Step | Builds on | Notes |
| --- | --- | --- |
| 3.01 Connector | `can()`, the API routes, audit log | Done first, on PR #43 |
| 3.02 Weekly review | reviews and submissions (1.13), check-ins (1.14), branch health (1.15), cron (2.03) | "Branches that turned red" is worked out from tasks and check-ins with the same rules as the map, because no history of colours exists until 3.07 |
| 3.03 Goals | projects (1.09) | Adds each goal to the weekly review |
| 3.04 Decisions | comments (1.10), search (2.07) | |
| 3.05 Shipped wall and streaks | approvals, check-ins, away days (2.08) | Adds the team's non-working weekdays setting; 3.02's "no check-ins" list moves onto it |
| 3.06 Overlays | map (1.15), skills (2.10), goals (3.03) | |
| 3.07 Time travel | cron | D1 free plan allows 100,000 writes a day: one row per project per team per day is far below it |
| 3.08 Real-time | `/api/changes` poll (1.16) | Durable Objects with SQLite storage are on the Workers free plan; hibernation keeps idle teams free |
| 3.09 Capture | tasks (1.11), PWA (2.01), uploads (2.06) | Drafts need tasks without a project: a schema change to `tasks.project_id` or a separate table, decided in that step |
| 3.10 Palette and saved views | tasks (1.11), search (2.07) | |

Proposed guide edits, for the founder to accept or not:

- Gate D (three outside teams, onboarded by hand) is the founder's to run; it is skipped here, and Phase 4 is built on
  Phase 3's draft PRs, as Gate B was for Phase 2.
- 3.02 says people with "no check-ins" without saying which days count. Until 3.05 adds the team's working days,
  Monday to Friday count, and someone away on all of them is left out.
