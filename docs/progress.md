# TishU build progress

`[ ]` not started · `[~]` built, waiting for the owner's checks · `[x]` done and committed

## Week 1 — Foundation
- [x] 01 Scaffold the monorepo
- [x] 02 Database, schema and seed data
- [x] 03 Design tokens and the app shell
- [x] 04 Move Quick Send in
- [x] 05 Automatic deploys to staging and production

## Week 2 — Sign-in and team
- [x] 06 Members and member codes
- [x] 07 Join, sessions and the first admin
- [x] 08 Devices, revoke, roles and project access
- [x] 09 The project tree
- [~] A  Gate A · Before interns get codes

## Week 3 — Tasks and prompts
- [x] 10 Tasks API
- [x] 11 Task screens
- [x] 12 Prompts
- [x] 13 Cheap live updates
- [ ] B  Gate B · The team uses it every day

## Week 4 — Notifications
- [x] 14 Inbox
- [x] 15 Make it installable
- [x] 16 Web push
- [x] 17 Scheduled reminders

## Week 5 — Map and team rhythm
- [x] 18 Project map
- [x] 19 Daily check-ins
- [x] 20 Calendar
- [x] 21 Templates

## Week 6 — Files, search, polish and launch
- [x] 22 Attachments
- [x] 23 Search
- [x] 24 Polish and accessibility
- [x] 25 Load test, backups and runbook
- [ ] C  Gate C · Launch

## Notes
<!-- Claude: add one line per step for decisions or deviations worth remembering, newest last. -->
- 01: AFK run on native Windows with portable Node 22 in `.tools/`; TypeScript pinned to 6.0.x for typescript-eslint; @cloudflare/vitest-plugin replaces the renamed pool-workers package.
- 02: local only with placeholder staging IDs; `team_id` added to every team-owned table (see docs/afk-report.md for all §5 departures).
- 03: fonts self-hosted for the CSP; 44px targets override the designs' 42px and 40px controls; two dark colours derived.
- 04: CSP via `_headers`, assets never inlined as data: URLs; received-text view taken from the live page, as the design has none.
- 05: workflow written, not pushed; smoke test added from tech-plan §13; owner steps in docs/deploy-setup.md.
- 06: last admin cannot be revoked; project chips offer leaf projects only; `pnpm e2e` re-seeds local data.
- 07: no live team-code check on /join (it would be an unthrottled oracle); minimal task and project reads added early for the cross-team test; `pnpm db:seed` prints a local admin code.
- 08: thin task, prompt and check-in routes added early for the Who-can tests; "Mark their tasks done" shown disabled, as the plan always allows it; "Sign out all my devices" replaces revoking yourself.
- 09: a member's tree hides branches above what they may see; archiving cascades down the tree.
- A: security review done (docs/security-gate-a.md); 7 kinds of gap fixed. Domain, production bootstrap and inviting interns are waiting on the owner.
- 05: real resources use the owner's names (`tishu-db-*`, `tishu-files-*`, `tishu-clips-*`), not those in docs/deploy-setup.md; PR checks added in `checks.yml`, separate from deploys.
- 10: "this week" is the next 7 IST days; Home holds your own tasks; status and checklist for assignee, creator or admin, everything else for creator or admin.
- 11: New task gains a Project field the design lacks; 44px controls override the designs' 34–40px; Edit task added under More options.
- 12: restore copies old text into a new version; the innermost braces win and JSON isn't a variable; field labels are the variable's name.
- 13: a poll reads 3 rows (session, member, team in one statement), and the session check can't be skipped; Home reads 56-73 rows; recursive queries force join order with CROSS JOIN.
- B: skipped on the AFK run, left `[ ]`: it needs 2–3 days of real use and the owner's feedback list.
- 14: notify() runs after the save and a failure there is only logged; a mentioned person gets one notification; everyone notified must still be able to see the task.
- 15: Lighthouse has no PWA check since v12, so Chrome's Page.getInstallabilityErrors stands in; the service worker never touches /api; icons upscaled from the 256px logo.
- 16: built and tested without a real phone; one VAPID pair for all environments; endpoints limited to real push services; the owner must add the secret for staging and production.
- 17: unused-code warning checks every run, not daily, to honour 6 hours; the deadline toggle defaults on though the design shows off; nobody gets a summary of nothing; 15 people per run.
- 18: no new API, built from the tree and the tasks list; people on a project are those with tasks in it; Move up and down alongside dragging; React Flow's attribution stays.
- 19: the count leaves out admins, as the design does; the feed shows only projects you can see; the design's Reply button isn't built.
- 20: a month has as many weeks as it needs; done tasks stay on the day they were due; a device in another zone still sees IST days.
- 21: a repeat's time is when its tasks are due, and they appear a day before; a repeat needs a project; using a template follows Create tasks for others; no backlog after an outage.
- 22: an allowlist with nothing that can run in a page; everything but raster images downloads; 30 uploads per person per hour; the paperclip attaches to the task, as attachments has no comment.
- 23: FTS5 as the guide says, which conflicts with Step 25's d1 export: the index can be rebuilt, so Step 25 must export around it; every result reloads from its real table with the access rules.
- 24: axe finds no serious issues on any screen, at both sizes and in both themes; dark primary darkened slightly to pass 4.5:1; whole cards are tap targets.
- 16: owner confirmed the real push on a second device, so this is ticked; Allow now clears an old subscription first, so VAPID rotation works.
- 25: `d1 export` can't do FTS5, and a plain `--table` export can't be restored (rows before their foreign key's table) and drops indexes, so backups write schema, indexes, then data, and a restore rebuilds search; attachments aren't backed up; Worker test timeout raised to 30 s, as busy-team tests passed 5 s under `pnpm test`.
- A: first production deploy is `v0.1.1`: `v0.1.0` was tagged on a stale local `main` and failed before touching anything. The production `CODE_PEPPER` was replaced before anyone joined.
- B: first feedback, ahead of the real-use list: Team was stuck left on a PC, so it now has two columns from 1024px; Team.dc.html is phone only, so that layout is ours. Still open: the owner's name is "Owner", with no way to change a name in the app.
- B: the admin area was hard to find, so admins get an Admin group in the sidebar, an Admin section on Team, and "create a project" buttons when there are none. None of these are in the designs.
- B: the owner asked for everyone to see the whole project tree (names, status, counts, people), working only where they're assigned: the one exception to the allowed-projects rule. Fixed too: non-admins couldn't click map boxes on a laptop. Still open: an admin can't change someone's projects after adding them.
