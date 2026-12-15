# Security gate E: ready for strangers and payments

Written for: the owner. This is the review the guide asks for at "Gate E · Ready for strangers and payments"
(docs/phases/phase-5-product.md). Unlike Gates A and C, it fixes what it finds: each gap below has a test that failed
first and passes now.

Test files are in `apps/worker/test/` unless they name another folder.

**How it was done:** a separate reviewer that had not written the code read every unauthenticated route, the share
links, hiring and trials, webhooks, file downloads, the connector and the AI features, and reported gaps. I then wrote
the sweeps in `gate-e.test.ts`, which try every route in the reviewed list as people who must not get through.

**What I ran, on branch `feat/gate-e` (on top of step 5.12, 740d20a):** the whole Worker suite, `packages/shared`,
`packages/tokens` and `apps/web`, plus typecheck, lint and Prettier. All passed. GitHub's checks did not run (you chose
to skip them while the billing stop is on), and Playwright (`pnpm e2e`) can't run here. See "Couldn't check here".

**In short:** no route lets one team read or change another team's things, and no public page shows an id, an email
address or a team's insides. The review found six gaps and the sweeps found a seventh; all seven are fixed. The worst
was medium: an app approved through the Claude connector kept working after the person's sign-in was reset.

## 1. The gaps and their fixes

| # | Gap | How bad | Fix | Test |
| --- | --- | --- | --- | --- |
| E1 | "Reset sign-in", a new email, revoking or ending someone deleted their sessions but left their connector approvals. Once they signed in again, an app they had approved (Claude) worked again without asking. | Medium | `signOutEverywhere` in `routes/members.ts` also ends their connector approvals. | `connector.test.ts` "Gate E: resetting someone's sign-in ends their approvals" |
| E2 | A share link's passcode lockout read the count of wrong tries, then wrote it plus one. Guesses sent at the same moment each read the same count, so many more than 5 could be tried. While the app was read-only, wrong tries weren't counted at all. | Low to medium | The try is counted in one statement before the passcode is checked; tries over the limit are refused unchecked. The right passcode gives back only its own try. While read-only, no passcode is checked (503). | `share-links.test.ts` "Gate E: counts wrong tries sent at the same moment", "checks no passcode while the app is read-only" |
| E3 | An opening without a trial template took any project id, including another team's, and the openings list joined projects and templates without a team filter, so that project's name could show. | Low | The project is always checked against the team; both joins are limited to the team. | `hiring.test.ts` "Gate E" block |
| E4 | Trial and decline emails go to the address an applicant typed, unconfirmed, with the team's name in the subject. Someone could name a team with spam and type a stranger's address. | Low | Subjects are now fixed words with no team name. The body still names the team. | `gate-e.test.ts` "emails to applicants" |
| E5 | A suspended team, or one closing down, still showed its openings, took applications and let applicants work on trials. | Low | The public opening, the form and the trial screens skip such teams (404, or an empty list). | `hiring.test.ts` "a suspended or closing team's openings and trials are gone" |
| E6 | Anyone could run up a gallery listing's report count by sending the report again and again. | Low | One address counts once per listing per day, in D1. The answer is the same either way. | `gate-e.test.ts` "gallery reports" |
| E7 | Found by the sweeps: inside `db.batch`, drizzle reads rows by column name, so two selected columns with the same name collapse and every later field shifts by one. The hiring openings list showed the template's title as the opening's title and lost the project name. | Low (wrong data on an owner's own screen, no leak) | The columns are aliased. The tests now refuse any batch that selects two columns with one name (`DB_BATCH_CHECK`, `src/db/client.ts`), and the whole suite passes with it on, so no other batch has the problem. | `db-batch.test.ts`, `hiring.test.ts` "lists each opening with its own title" |

Also fixed: three error codes from step 5.10 (`too_many_share_links`, `passcode_required`, `too_many_tries`) had no
plain-words message. `logging.test.ts` catches this and now passes.

## 2. The sweeps (`gate-e.test.ts`)

- **Another team's things.** One of each kind of thing a route can name (task, project, member, prompt, guide,
  template, saved view, capture, share link, opening) is made in a second team. Every signed-in route that names one
  (50 routes) is tried by the first team's owner. None succeeds. Every read and delete says "not found"; a write either
  says "not found" or refuses the empty body (400) before looking anything up. The second team's task is unchanged.
- **A lower role and a guest.** A guest and a member who wasn't given project B try every task and project route on
  project B's things. None succeeds.
- **Applicants and share links.** A share link token sent as a session, and as a trial pass, is refused (401) by every
  signed-in route (200 routes). The trial pass itself is tested in `hiring.test.ts`: it reaches one task only and
  gets 401 everywhere else.
- **Bad input.** Every write route the public or a session can reach (over 80) gets eight bad bodies: not JSON, null,
  a list, a string, a huge number, `__proto__` and `constructor` keys, 60 levels of nesting, and wrong types. None
  makes the Worker fail on its side (5xx).
- **Public answers.** Health, status, sign-in options, a share link's view, an opening's page and the gallery (list and
  one listing) carry no key such as `teamId`, `memberId`, `userId`, `email`, `createdBy` or `submittedBy`, no id of
  the team or its people under any name, and nothing shaped like an email address.

## 3. Webhooks, files, the connector and AI

The reviewer checked these against their rules and found them sound, apart from E1:

- **Webhooks:** Paddle and the email provider (Svix) both check an HMAC signature over the raw body with a time window
  before reading anything (`billing.test.ts`, `email.test.ts`).
- **Files:** downloads are served only from the files hostname, with a signed, short-lived address; the app's origin
  never serves a file (`files.test.ts`, `routes.test.ts` "the files hostname").
- **Connector:** OAuth with PKCE, single-use codes, rotating refresh tokens, scopes per tool, and every tool calls the
  API in-process as the person who approved it, so the API's own checks apply (`connector.test.ts`).
- **AI:** per-team and global monthly budgets, no prompt text in logs, and text from users and tools passed as data
  (`ai.test.ts`).

## 4. Every route

Generated from the reviewed list in `apps/worker/test/route-list.ts`, which `routes.test.ts` checks against the app,
so a route can't be added without a row. Every route also passes the per-address limit (IP_LIMIT), the body size
limit and, on writes, the Origin and JSON checks. Bodies and query strings go through Zod schemas from
`packages/shared`. 267 rows: 200 signed-in, 50 signed-out, 17 operator.

| Route | Auth | Team filter | Rate limit | Permission and validation |
| --- | --- | --- | --- | --- |
| `GET /api/health` | none | no team data | PUBLIC_LIMIT | step 5.08: database, storage and cron state only; reads one row, writes nothing |
| `GET /api/status` | none | no team data | PUBLIC_LIMIT | step 5.08: the operator's status note, meant for everyone; no team data |
| `ALL /api/clip/:id` | none | no team data | PUBLIC_LIMIT | 405 for other methods |
| `PUT /api/clip/:id` | none | no team data | PUBLIC_LIMIT | Quick Send: anonymous, encrypted in the browser, no link to team data |
| `GET /api/clip/:id` | none | no team data | PUBLIC_LIMIT | Quick Send: 256-bit id |
| `DELETE /api/clip/:id` | none | no team data | PUBLIC_LIMIT | Quick Send: 256-bit id |
| `GET /api/auth/google/start` | none | no team data | PUBLIC_LIMIT | starts sign-in: state, PKCE, nonce |
| `GET /api/auth/google/callback` | none | no team data | PUBLIC_LIMIT | finishes sign-in: state, PKCE, nonce, ID token checks, invitation |
| `GET /api/auth/google/fake` | none | no team data | PUBLIC_LIMIT | local only; 404 anywhere else |
| `GET /api/auth/google/fake/approve` | none | no team data | PUBLIC_LIMIT | local only; 404 anywhere else |
| `POST /api/auth/signout` | none | no team data | PUBLIC_LIMIT | deletes only the session it was sent with |
| `GET /api/auth/microsoft/start` | none | no team data | PUBLIC_LIMIT | starts sign-in: state, PKCE, nonce |
| `GET /api/auth/microsoft/callback` | none | no team data | PUBLIC_LIMIT | finishes sign-in: state, PKCE, nonce, issuer = tenant, audience; email only if Microsoft verified it |
| `GET /api/auth/microsoft/fake` | none | no team data | PUBLIC_LIMIT | local only; 404 anywhere else |
| `GET /api/auth/microsoft/fake/approve` | none | no team data | PUBLIC_LIMIT | local only; 404 anywhere else |
| `GET /api/auth/options` | none | no team data | PUBLIC_LIMIT | which ways in are set up; no account data |
| `POST /api/auth/email/start` | none | no team data | PUBLIC_LIMIT | Zod body; per-address and per-IP limits in D1; same answer for every address; code stored hashed |
| `POST /api/auth/email/verify` | none | no team data | PUBLIC_LIMIT | Zod body; per-address and per-IP limits; 5 tries a code, counted atomically; single use; 10 minutes |
| `GET /api/setup` | none | makes a new team | PUBLIC_LIMIT | the setup grant from a Google sign-in with no team (hashed, 30 minutes); only that account's own state |
| `POST /api/setup/team` | none | makes a new team | PUBLIC_LIMIT | the setup grant; waitlist gate; per-account and per-address creation limits in D1; Zod body |
| `GET /api/email/unsubscribe/:token` | none | the token's member | PUBLIC_LIMIT | the 128-bit-plus token from one email, stored hashed; says only which email it stops |
| `POST /api/email/unsubscribe/:token` | none | the token's member | PUBLIC_LIMIT | the token; turns off only that email for that member; no Origin or JSON check (RFC 8058 one-click) |
| `POST /api/email/webhook` | none | the sent message's row | PUBLIC_LIMIT | Svix HMAC-SHA256 signature, 5-minute window; acts only on bounce and complaint, by address hash |
| `POST /api/billing/webhook` | none | team named in the signed payload | PUBLIC_LIMIT | Paddle's HMAC signature, 30 s window; each event applied once |
| `POST /api/waitlist` | none | no team data | PUBLIC_LIMIT | honeypot; 5 an hour per address and 200 an hour in all, in D1; same answer for new, repeat and bot |
| `GET /api/me` | session | session team | SESSION_LIMIT | own member |
| `GET /api/teams` | session | session team | SESSION_LIMIT | own account's live memberships; not through the connector |
| `POST /api/teams` | session | session team | SESSION_LIMIT | own account; waitlist gate; per-account and per-address creation limits; moves this session only |
| `POST /api/teams/switch` | session | session team | SESSION_LIMIT | only to a team where this account has a live membership, else 404; this session only |
| `POST /api/teams/leave` | session | session team | SESSION_LIMIT | own membership; the only owner can't leave |
| `POST /api/teams/transfer` | session | session team | SESSION_LIMIT | can("transfer_ownership"), else 404; target active in this team and not a guest |
| `GET /api/teams/checklist` | session | session team | SESSION_LIMIT | can("see_setup_checklist"), else 404 |
| `POST /api/teams/checklist/dismiss` | session | session team | SESSION_LIMIT | can("see_setup_checklist"), else 404 |
| `PATCH /api/me/preferences` | session | session team | SESSION_LIMIT | own member |
| `GET /api/me/sign-in-methods` | session | session team | SESSION_LIMIT | own account only; 404 for the connector |
| `DELETE /api/me/sign-in-methods/:id` | session | session team | SESSION_LIMIT | own account only, else 404; not the last; not the one this session used; signs out its sessions |
| `POST /api/logout/all` | session | session team | SESSION_LIMIT | own sessions |
| `GET /api/devices` | session | session team | SESSION_LIMIT | own sessions |
| `POST /api/devices/sign-out-others` | session | session team | SESSION_LIMIT | own sessions |
| `GET /api/devices/push` | session | session team | SESSION_LIMIT | this session's push subscription |
| `POST /api/devices` | session | session team | SESSION_LIMIT | this session's push subscription |
| `DELETE /api/devices` | session | session team | SESSION_LIMIT | this session's push subscription |
| `DELETE /api/devices/:id` | session | session team | SESSION_LIMIT | own sessions; 404 for anyone else's |
| `GET /api/changes` | session | session team | SESSION_LIMIT | the team's change stamp |
| `GET /api/live` | session | session team | SESSION_LIMIT | WebSocket to own team's room only; Origin checked; events carry kind and id, never content |
| `GET /api/home` | session | session team | SESSION_LIMIT | allowed projects |
| `GET /api/risk` | session | session team | SESSION_LIMIT | allowed projects where can("see_risk"); empty for members and guests |
| `GET /api/notifications` | session | session team | SESSION_LIMIT | own notifications |
| `GET /api/updates` | session | session team | SESSION_LIMIT | can("manage_updates"), else 404; this team only |
| `POST /api/updates` | session | session team | SESSION_LIMIT | can("manage_updates"), else 404; facts compiled from this team only; no names |
| `GET /api/updates/facts` | session | session team | SESSION_LIMIT | can("manage_updates"), else 404; this team's month only; no names |
| `GET /api/updates/:id` | session | session team | SESSION_LIMIT | can("manage_updates"); this team's, else 404 |
| `PUT /api/updates/:id` | session | session team | SESSION_LIMIT | can("manage_updates"); this team's, else 404 |
| `DELETE /api/updates/:id` | session | session team | SESSION_LIMIT | can("manage_updates"); this team's, else 404 |
| `GET /api/notifications/unread` | session | session team | SESSION_LIMIT | own notifications |
| `POST /api/notifications/read-all` | session | session team | SESSION_LIMIT | own notifications |
| `POST /api/notifications/:id/read` | session | session team | SESSION_LIMIT | own notifications |
| `GET /api/team` | session | session team | SESSION_LIMIT | the team's names and roles; no emails |
| `GET /api/team/health` | session | session team | SESSION_LIMIT | can("team_settings") |
| `GET /api/team/usage` | session | session team | SESSION_LIMIT | can("see_usage") |
| `ALL /api/team/deletion/*` | session | session team | SESSION_LIMIT | can("delete_team"), owner only, before any deletion route |
| `GET /api/team/deletion` | session | session team | SESSION_LIMIT | can("delete_team"); this team only |
| `POST /api/team/deletion` | session | session team | SESSION_LIMIT | can("delete_team"); typed team name; no running subscription |
| `DELETE /api/team/deletion` | session | session team | SESSION_LIMIT | can("delete_team"); only before the 30 days are up |
| `GET /api/exports` | session | session team | SESSION_LIMIT | can("export_team") or can("export_own_data"); personal ones only their own |
| `POST /api/exports` | session | session team | SESSION_LIMIT | as GET; one building at a time; 3 a day |
| `POST /api/exports/:id/continue` | session | session team | SESSION_LIMIT | this team's export, and the asker's own if personal; else 404 |
| `POST /api/exports/:id/link` | session | session team | SESSION_LIMIT | as continue; ready and not expired; signed files-host link |
| `POST /api/members/:id/erase` | session | session team | SESSION_LIMIT | can("erase_member"); this team; revoked or ended only; typed name |
| `GET /api/billing` | session | session team | SESSION_LIMIT | can("manage_billing"); this team only |
| `POST /api/billing/checkout` | session | session team | SESSION_LIMIT | can("manage_billing"); free plan only; link checked |
| `POST /api/billing/portal` | session | session team | SESSION_LIMIT | can("manage_billing"); this team's customer; link checked |
| `GET /api/ai/status` | session | session team | SESSION_LIMIT | can("use_ai"); says only whether AI is available and why not |
| `GET /api/ai` | session | session team | SESSION_LIMIT | can("see_ai_usage"); this team's usage only |
| `PATCH /api/ai` | session | session team | SESSION_LIMIT | can("manage_ai"); budget capped at the deployment default |
| `POST /api/ai/explain` | session | session team | SESSION_LIMIT | can("use_ai"); only a task or guide this person can read; cached per team |
| `POST /api/ai/translate` | session | session team | SESSION_LIMIT | can("use_ai"); only a task or guide this person can read; only the team's languages |
| `POST /api/ai/notes` | session | session team | SESSION_LIMIT | can("use_ai"); same lists as task-draft; decisions only for someone who may record one; saves nothing |
| `POST /api/ai/pre-review` | session | session team | SESSION_LIMIT | can("use_ai"); task visible, waiting for review and mayReview, else 404; kept per hand-in; never moves the task |
| `POST /api/ai/pre-review/preview` | session | session team | SESSION_LIMIT | team setting on and maySubmit (the person doing it), else 404; saves nothing; never moves the task |
| `POST /api/ai/ask` | session | session team | SESSION_LIMIT | can("use_ai"); task visible, else 404; answers only from the task and its guides; kept on the task |
| `GET /api/ai/questions` | session | session team | SESSION_LIMIT | task visible, else 404; that task's questions only |
| `POST /api/ai/risk-advice` | session | session team | SESSION_LIMIT | can("use_ai"); only tasks the radar shows this person (can("see_risk")); titles and reasons only; nothing kept |
| `POST /api/ai/review-summary` | session | session team | SESSION_LIMIT | can("use_ai") and can("manage_weekly_review"), else 404; an unpublished review of this team; counts, no names; saves nothing |
| `POST /api/ai/monthly-update` | session | session team | SESSION_LIMIT | can("use_ai") and can("manage_updates"), else 404; this team's facts, no names; saves nothing |
| `GET /api/ai/guide-gaps` | session | session team | SESSION_LIMIT | can("see_guide_gaps"); guide readable, else 404; only questions on tasks this person can see |
| `POST /api/ai/task-draft` | session | session team | SESSION_LIMIT | can("use_ai"); lists only what this person could pick in New task; saves nothing |
| `PATCH /api/team/settings` | session | session team | SESSION_LIMIT | can("team_settings") |
| `PATCH /api/team/sign-in` | session | session team | SESSION_LIMIT | can("team_settings"); Zod body: at least one way; never the way the admin is signed in with |
| `PATCH /api/team/rhythm` | session | session team | SESSION_LIMIT | can("team_settings"); Zod body: working days and the streak switch |
| `ALL /api/prompts/*` | session | session team | SESSION_LIMIT | can("see_team_library"): guests get an empty list and 404 for the rest |
| `ALL /api/updates/*` | session | session team | SESSION_LIMIT | can("manage_updates") for every updates route, else 404 |
| `ALL /api/members/*` | session | session team | SESSION_LIMIT | can("manage_members") for every members route |
| `GET /api/members` | session | session team | SESSION_LIMIT | can("manage_members") |
| `GET /api/members/options` | session | session team | SESSION_LIMIT | can("manage_members") |
| `POST /api/members` | session | session team | SESSION_LIMIT | can("manage_members", targetRole) |
| `PATCH /api/members/:id` | session | session team | SESSION_LIMIT | can("manage_members", targetRole) |
| `POST /api/members/:id/revoke` | session | session team | SESSION_LIMIT | can("manage_members", targetRole) |
| `POST /api/members/:id/restore` | session | session team | SESSION_LIMIT | can("manage_members", targetRole) |
| `GET /api/members/:id/handover` | session | session team | SESSION_LIMIT | can("manage_members", targetRole); candidates are people who can see each project |
| `POST /api/members/:id/handover` | session | session team | SESSION_LIMIT | can("manage_members", targetRole); every pick checked against what they hold and who may take it |
| `POST /api/members/:id/invite` | session | session team | SESSION_LIMIT | can("manage_members", targetRole); invited only; one per 10 minutes; email limits |
| `POST /api/members/:id/reset-sign-in` | session | session team | SESSION_LIMIT | can("manage_members", targetRole) |
| `GET /api/projects/history` | session | session team | SESSION_LIMIT | can("see_map_history"); today's visible tree only, counts cut down to allowed projects |
| `GET /api/projects/overlays` | session | session team | SESSION_LIMIT | can("see_map_overlays"); every fact cut down to allowed projects |
| `GET /api/projects/tree` | session | session team | SESSION_LIMIT | whole tree but for guests; canManage from can() |
| `GET /api/projects/owners` | session | session team | SESSION_LIMIT | manages at least one project |
| `GET /api/projects/:id` | session | session team | SESSION_LIMIT | allowed projects |
| `GET /api/projects/:id/people` | session | session team | SESSION_LIMIT | allowed projects |
| `POST /api/projects` | session | session team | SESSION_LIMIT | can("manage_projects", parent) |
| `PATCH /api/projects/:id` | session | session team | SESSION_LIMIT | can("manage_projects") here and at the new parent |
| `POST /api/projects/:id/archive` | session | session team | SESSION_LIMIT | can("manage_projects") |
| `POST /api/tasks/:id/files` | session | session team | SESSION_LIMIT | a task they can work on |
| `GET /api/tasks` | session | session team | SESSION_LIMIT | allowed projects |
| `POST /api/tasks` | session | session team | SESSION_LIMIT | can("create_task"); a captureId must be their own draft |
| `GET /api/tasks/:id` | session | session team | SESSION_LIMIT | allowed projects |
| `PATCH /api/tasks/:id` | session | session team | SESSION_LIMIT | can("edit_task") and can("assign_task"); status moves by canMoveStatus |
| `POST /api/tasks/:id/archive` | session | session team | SESSION_LIMIT | can("edit_task") |
| `POST /api/tasks/:id/submit` | session | session team | SESSION_LIMIT | the assignee, when there's a reviewer |
| `POST /api/tasks/:id/review` | session | session team | SESSION_LIMIT | can("review_submission") |
| `PUT /api/tasks/:id/skills` | session | session team | SESSION_LIMIT | can("edit_task", details) and can("tag_skills") |
| `PUT /api/tasks/:id/guides` | session | session team | SESSION_LIMIT | can("edit_task", details) and can read each guide |
| `POST /api/tasks/:id/checklist` | session | session team | SESSION_LIMIT | can("edit_task", details) |
| `PATCH /api/tasks/:id/checklist/:itemId` | session | session team | SESSION_LIMIT | can("edit_task", checklist) |
| `DELETE /api/tasks/:id/checklist/:itemId` | session | session team | SESSION_LIMIT | can("edit_task", details) |
| `POST /api/tasks/:id/comments` | session | session team | SESSION_LIMIT | can("comment") |
| `GET /api/files/:id` | session | session team | SESSION_LIMIT | a task in their allowed projects |
| `DELETE /api/files/:id` | session | session team | SESSION_LIMIT | uploader or a task editor |
| `GET /api/search` | session | session team | SESSION_LIMIT | allowed projects |
| `GET /api/palette` | session | session team | SESSION_LIMIT | allowed projects; readable guides; no people for guests; 120 a minute each |
| `GET /api/views` | session | session team | SESSION_LIMIT | own views and the team's shared ones |
| `POST /api/views` | session | session team | SESSION_LIMIT | can("share_view") to share; filters must name what the saver can see; 50 each |
| `PATCH /api/views/:id` | session | session team | SESSION_LIMIT | visible or 404; can("edit_view"); can("share_view") to share |
| `DELETE /api/views/:id` | session | session team | SESSION_LIMIT | visible or 404; can("edit_view") |
| `ALL /api/captures/*` | session | session team | SESSION_LIMIT | can("capture") or 404, before any capture route |
| `GET /api/captures` | session | session team | SESSION_LIMIT | can("capture"); own drafts only |
| `POST /api/captures` | session | session team | SESSION_LIMIT | can("capture"); 200 drafts each |
| `PATCH /api/captures/:id` | session | session team | SESSION_LIMIT | can("capture"); own draft or 404 |
| `DELETE /api/captures/:id` | session | session team | SESSION_LIMIT | can("capture"); own draft or 404 |
| `POST /api/captures/:id/files` | session | session team | SESSION_LIMIT | can("capture"); own draft; 5 files; upload checks and limit |
| `GET /api/captures/:id/files/:fileId` | session | session team | SESSION_LIMIT | can("capture"); own draft or 404; signed link |
| `GET /api/prompts` | session | session team | SESSION_LIMIT | the team's prompts |
| `POST /api/prompts` | session | session team | SESSION_LIMIT | can("edit_prompts") |
| `GET /api/prompts/:id` | session | session team | SESSION_LIMIT | the team's prompts |
| `PATCH /api/prompts/:id` | session | session team | SESSION_LIMIT | can("edit_prompts") |
| `POST /api/prompts/:id/restore` | session | session team | SESSION_LIMIT | can("edit_prompts") |
| `POST /api/prompts/:id/archive` | session | session team | SESSION_LIMIT | can("edit_prompts") |
| `PUT /api/prompts/:id/answers` | session | session team | SESSION_LIMIT | own answers |
| `DELETE /api/prompts/:id/answers` | session | session team | SESSION_LIMIT | own answers |
| `GET /api/guides` | session | session team | SESSION_LIMIT | guides they can read |
| `POST /api/guides` | session | session team | SESSION_LIMIT | can("write_guides") where it goes |
| `GET /api/guides/:id` | session | session team | SESSION_LIMIT | guides they can read |
| `GET /api/guides/:id/versions/:version` | session | session team | SESSION_LIMIT | guides they can read |
| `PATCH /api/guides/:id` | session | session team | SESSION_LIMIT | can("write_guides"), both ends of a move |
| `POST /api/guides/:id/restore` | session | session team | SESSION_LIMIT | can("write_guides") |
| `POST /api/guides/:id/archive` | session | session team | SESSION_LIMIT | can("write_guides") |
| `GET /api/checkins/today` | session | session team | SESSION_LIMIT | own check-in |
| `POST /api/checkins` | session | session team | SESSION_LIMIT | can("comment") |
| `POST /api/checkins/:id/resolve` | session | session team | SESSION_LIMIT | can("resolve_blocked") |
| `GET /api/availability` | session | session team | SESSION_LIMIT | can("see_availability") |
| `POST /api/availability` | session | session team | SESSION_LIMIT | can("set_availability") |
| `DELETE /api/availability/:id` | session | session team | SESSION_LIMIT | can("set_availability") |
| `GET /api/templates` | session | session team | SESSION_LIMIT | the team's templates |
| `POST /api/templates` | session | session team | SESSION_LIMIT | can("manage_templates") |
| `PUT /api/templates/:id` | session | session team | SESSION_LIMIT | can("manage_templates") |
| `POST /api/templates/:id/archive` | session | session team | SESSION_LIMIT | can("manage_templates") |
| `POST /api/templates/:id/use` | session | session team | SESSION_LIMIT | can("create_task") |
| `GET /api/skills` | session | session team | SESSION_LIMIT | can("tag_skills") |
| `GET /api/skills/map` | session | session team | SESSION_LIMIT | can("tag_skills"); counts by can("see_skill_counts"), grid by can("see_skill_grid") |
| `GET /api/skills/people/:memberId` | session | session team | SESSION_LIMIT | can("tag_skills"); a live member of the team; counts by can("see_skill_counts") |
| `GET /api/skills/suggest` | session | session team | SESSION_LIMIT | can("create_task") for someone else in a project they can see |
| `GET /api/handover/wrap-up` | session | session team | SESSION_LIMIT | their own, and can("read_handover") for people ending within 7 days |
| `GET /api/handover/:memberId` | session | session team | SESSION_LIMIT | a non-guest of the team; can("read_handover") |
| `PUT /api/handover/:memberId/note` | session | session team | SESSION_LIMIT | can("read_handover") or 404; can("write_handover") or 403 |
| `GET /api/certificates` | session | session team | SESSION_LIMIT | the team's for can("issue_certificates"), otherwise their own |
| `GET /api/certificates/settings` | session | session team | SESSION_LIMIT | can("issue_certificates") |
| `PUT /api/certificates/settings` | session | session team | SESSION_LIMIT | can("issue_certificates") |
| `GET /api/certificates/facts` | session | session team | SESSION_LIMIT | can("issue_certificates"); a non-guest member of the team |
| `POST /api/certificates` | session | session team | SESSION_LIMIT | can("issue_certificates"); facts worked out on the server; tasks must be their approved work |
| `GET /api/certificates/:id` | session | session team | SESSION_LIMIT | the team's; can("see_certificates", memberId) |
| `POST /api/certificates/:id/revoke` | session | session team | SESSION_LIMIT | can("issue_certificates") |
| `PATCH /api/certificates/:id` | session | session team | SESSION_LIMIT | can("issue_certificates"); task titles can only be removed |
| `GET /api/portfolio` | session | session team | SESSION_LIMIT | can("manage_portfolio", themselves) |
| `PUT /api/portfolio` | session | session team | SESSION_LIMIT | can("manage_portfolio", themselves) |
| `GET /api/public/verify/:publicId` | none | one item, by its public id or handle | PUBLIC_LIMIT | 128-bit public id; who, role, dates and valid or revoked only; no emails |
| `GET /api/public/portfolio/:handle` | none | one item, by its public id or handle | PUBLIC_LIMIT | only when its owner turned it on; no revoked or hidden items; no emails |
| `GET /api/public/share/:token` | none | one item, by its public id or handle | PUBLIC_LIMIT | 256-bit token kept hashed; 404 when revoked, expired or closed; passcode header, locks after 5 tries; no comments, check-ins, guides, files, prompts, emails or ids |
| `GET /api/share-links` | session | session team | SESSION_LIMIT | live links filtered by can("manage_share_links") |
| `POST /api/share-links` | session | session team | SESSION_LIMIT | project in team or 404; can("manage_share_links") or 404; 100 live links per team |
| `POST /api/share-links/:id/revoke` | session | session team | SESSION_LIMIT | link in team or 404; can("manage_share_links") or 404 |
| `GET /api/public/gallery` | none | one item, by its public id or handle | PUBLIC_LIMIT | approved only; no ids, people, projects or team |
| `GET /api/public/gallery/:publicId` | none | one item, by its public id or handle | PUBLIC_LIMIT | 128-bit public id; approved only or 404; the scrubbed copy and nothing else |
| `POST /api/public/gallery/:publicId/report` | none | one item, by its public id or handle | PUBLIC_LIMIT | approved only or 404; adds one to a count |
| `GET /api/public/openings/:publicId` | none | one item, by its public id or handle | PUBLIC_LIMIT | 128-bit public id; open openings only or 404; the team's name and nothing else of it |
| `POST /api/public/openings/:publicId/apply` | none | one item, by its public id or handle | PUBLIC_LIMIT | per-IP and per-opening limits in D1; honeypot; consent required; Zod body; same answer every time |
| `GET /api/trial` | none | the pass holder's own applications | PUBLIC_LIMIT | the trial pass (hashed, 12 hours); only applications under that verified address; one task each |
| `POST /api/trial/:applicantId/submit` | none | the pass holder's own applications | PUBLIC_LIMIT | the trial pass; only an application under that address or 404; Zod body |
| `POST /api/trial/signout` | none | the pass holder's own applications | PUBLIC_LIMIT | ends only the pass it was sent with |
| `ALL /api/hiring/*` | session | session team | SESSION_LIMIT | can("manage_hiring") or 404, before any hiring route |
| `GET /api/hiring/openings` | session | session team | SESSION_LIMIT | can("manage_hiring") or 404; own team only |
| `POST /api/hiring/openings` | session | session team | SESSION_LIMIT | can("manage_hiring") or 404; template and project in team; 20 open per team |
| `PATCH /api/hiring/openings/:id` | session | session team | SESSION_LIMIT | can("manage_hiring") or 404; opening in team or 404 |
| `GET /api/hiring/openings/:id/applicants` | session | session team | SESSION_LIMIT | can("manage_hiring") or 404; opening in team or 404 |
| `POST /api/hiring/applicants/:id/trial` | session | session team | SESSION_LIMIT | can("manage_hiring") or 404; applicant in team or 404; new only |
| `POST /api/hiring/applicants/:id/accept` | session | session team | SESSION_LIMIT | can("manage_hiring") or 404; applicant in team or 404; the "Add person" checks |
| `POST /api/hiring/applicants/:id/decline` | session | session team | SESSION_LIMIT | can("manage_hiring") or 404; applicant in team or 404 |
| `DELETE /api/hiring/applicants/:id` | session | session team | SESSION_LIMIT | can("manage_hiring") or 404; applicant in team or 404; not accepted ones |
| `POST /api/gallery/preview` | session | session team | SESSION_LIMIT | can("submit_to_gallery") or 404; template in team or 404; returns the scrubbed copy |
| `POST /api/gallery` | session | session team | SESSION_LIMIT | can("submit_to_gallery") or 404; template in team or 404; copy built on the server; 10 waiting per team |
| `GET /api/gallery/mine` | session | session team | SESSION_LIMIT | can("submit_to_gallery") or 404; own team only |
| `POST /api/gallery/:id/withdraw` | session | session team | SESSION_LIMIT | can("submit_to_gallery") or 404; submission in team or 404 |
| `POST /api/gallery/use/:publicId` | session | session team | SESSION_LIMIT | can("manage_templates") or 404; approved only; team guides only with can("write_guides") |
| `ALL /api/oauth/*` | none | no team data | OAUTH_LIMIT | OAUTH_LIMIT per address; CORS for apps |
| `OPTIONS /api/oauth/*` | none | no team data | OAUTH_LIMIT | CORS preflight only |
| `POST /api/oauth/register` | none | no team data | OAUTH_LIMIT | dynamic registration: https or loopback redirects only; public clients only |
| `POST /api/oauth/token` | none | the grant's team | OAUTH_LIMIT | single-use 5-minute code, exact redirect, PKCE S256; refresh rotates, reuse revokes the grant |
| `POST /api/oauth/revoke` | none | the grant's team | OAUTH_LIMIT | revokes only the grant the token belongs to |
| `GET /api/connector/consent` | session | session team | SESSION_LIMIT | checks the app and its redirect; shows whether can("use_connector") |
| `POST /api/connector/consent` | session | session team | SESSION_LIMIT | can("use_connector"); the code is for this member and team only |
| `GET /.well-known/oauth-protected-resource` | none | no team data | OAUTH_LIMIT | fixed metadata; nothing secret |
| `GET /.well-known/oauth-protected-resource/mcp` | none | no team data | OAUTH_LIMIT | fixed metadata; nothing secret |
| `GET /.well-known/oauth-authorization-server` | none | no team data | OAUTH_LIMIT | fixed metadata; nothing secret |
| `POST /mcp` | none | the token's team, through the API | OAUTH_LIMIT | connector token; scope per tool; the API's own checks |
| `OPTIONS /mcp` | none | no team data | OAUTH_LIMIT | CORS preflight only |
| `GET /mcp` | none | no team data | OAUTH_LIMIT | 405 |
| `DELETE /mcp` | none | no team data | OAUTH_LIMIT | 405 |
| `PUT /mcp` | none | no team data | OAUTH_LIMIT | 405 |
| `PATCH /mcp` | none | no team data | OAUTH_LIMIT | 405 |
| `GET /api/connector/apps` | session | session team | SESSION_LIMIT | can("use_connector") or 404 |
| `ALL /api/reviews/*` | session | session team | SESSION_LIMIT | can("see_weekly_review") or 404, before any review route |
| `GET /api/reviews` | session | session team | SESSION_LIMIT | can("see_weekly_review") or 404; drafts only with can("manage_weekly_review") |
| `GET /api/reviews/:id` | session | session team | SESSION_LIMIT | the team's review; a draft needs manage_weekly_review; facts limited to projects they see |
| `PUT /api/reviews/:id/notes` | session | session team | SESSION_LIMIT | can("manage_weekly_review") or 404; 409 once published |
| `POST /api/reviews/:id/publish` | session | session team | SESSION_LIMIT | can("manage_weekly_review") or 404; 409 once published |
| `ALL /api/goals/*` | session | session team | SESSION_LIMIT | can("see_goals") or 404, before any goal route |
| `GET /api/goals` | session | session team | SESSION_LIMIT | the team's goals for one quarter; linked branches named only if the member sees them |
| `GET /api/goals/:id` | session | session team | SESSION_LIMIT | the team's goal, not archived, or 404 |
| `POST /api/goals` | session | session team | SESSION_LIMIT | can("manage_goals") or 404; Zod body; 409 past five active goals a quarter |
| `PUT /api/goals/:id` | session | session team | SESSION_LIMIT | can("manage_goals") or 404; the team's goal; 409 past five active goals a quarter |
| `POST /api/goals/:id/archive` | session | session team | SESSION_LIMIT | can("manage_goals") or 404; the team's goal |
| `ALL /api/decisions/*` | session | session team | SESSION_LIMIT | can("see_decisions") or 404, before any decision route |
| `GET /api/decisions` | session | session team | SESSION_LIMIT | the team's decisions in projects the member sees, and team-wide ones |
| `GET /api/decisions/:id` | session | session team | SESSION_LIMIT | the team's decision, in a project the member sees, or 404 |
| `POST /api/decisions` | session | session team | SESSION_LIMIT | can("record_decision") on its project or 403; Zod body; 409 when the old one is already replaced |
| `PUT /api/decisions/:id` | session | session team | SESSION_LIMIT | can("record_decision") on its project or 403; 409 after 24 hours |
| `ALL /api/shipped/*` | session | session team | SESSION_LIMIT | can("see_shipped") or 404, before any shipped route |
| `GET /api/shipped` | session | session team | SESSION_LIMIT | this team week's approvals on unarchived tasks in projects the member sees |
| `PUT /api/shipped/:id/reaction` | session | session team | SESSION_LIMIT | an approval the member can see, or 404; one reaction per person |
| `DELETE /api/shipped/:id/reaction` | session | session team | SESSION_LIMIT | an approval the member can see, or 404; removes only their own |
| `POST /api/connector/apps/:id/revoke` | session | session team | SESSION_LIMIT | can("use_connector") or 404; the team's grants only |
| `ALL /api/operator/*` | operator | all teams (operator only) | PUBLIC_LIMIT | operator session or 404, before any route |
| `GET /api/operator/me` | operator | all teams (operator only) | PUBLIC_LIMIT | the operator's own address and session end |
| `POST /api/operator/signout` | operator | all teams (operator only) | PUBLIC_LIMIT | ends only this session; audited |
| `GET /api/operator/teams` | operator | all teams (operator only) | PUBLIC_LIMIT | numbers only: name, plan, seats, last active day, storage, AI spend, requests |
| `GET /api/operator/teams/:id` | operator | all teams (operator only) | PUBLIC_LIMIT | numbers only; 404 for no such team |
| `POST /api/operator/teams/:id/plan` | operator | all teams (operator only) | PUBLIC_LIMIT | Zod body with a reason; 409 while billing is active; audited in both logs |
| `GET /api/operator/gallery` | operator | all teams (operator only) | PUBLIC_LIMIT | the public copy only; never a team's own work |
| `POST /api/operator/gallery/:id/approve` | operator | all teams (operator only) | PUBLIC_LIMIT | pending only; audited |
| `POST /api/operator/gallery/:id/reject` | operator | all teams (operator only) | PUBLIC_LIMIT | pending only; audited |
| `POST /api/operator/gallery/:id/remove` | operator | all teams (operator only) | PUBLIC_LIMIT | pending or approved; audited |
| `POST /api/operator/teams/:id/suspend` | operator | all teams (operator only) | PUBLIC_LIMIT | Zod body with a reason; 409 when already suspended; audited in both logs |
| `POST /api/operator/teams/:id/unsuspend` | operator | all teams (operator only) | PUBLIC_LIMIT | Zod body with a reason; 409 when not suspended; audited in both logs |
| `GET /api/operator/waitlist` | operator | all teams (operator only) | PUBLIC_LIMIT | addresses on the waitlist; no team data |
| `POST /api/operator/waitlist/:id/approve` | operator | all teams (operator only) | PUBLIC_LIMIT | 409 once approved; audited |
| `GET /api/operator/audit` | operator | all teams (operator only) | PUBLIC_LIMIT | the operator log, newest first |
| `POST /api/operator/status` | operator | all teams (operator only) | PUBLIC_LIMIT | step 5.08: Zod body, plain text up to 280 characters; audited |
| `POST /api/operator/status/clear` | operator | all teams (operator only) | PUBLIC_LIMIT | step 5.08: 409 when there's no note; audited |

## 5. Couldn't check here

- **Playwright** (`pnpm e2e`): no browser here. The screens didn't change in this gate apart from the openings list
  now showing the right titles.
- **GitHub's checks:** skipped by your choice while the billing stop is on; I ran the same checks here.
- **Real Cloudflare limits:** the rate limits are tested against Miniflare's, set to staging's numbers.
- **Not covered by the review:** where Paddle's `custom_data.team_id` comes from (it is set by the app at checkout,
  and the webhook is signed, but nobody traced every path that sets it); whether the gallery's scrubber catches every
  name a team might write into a template; and whether a guide attached to a task shows to someone who can see the
  task but not the guide's project. Each has tests of its own from its step; none was re-checked here.
- **Kinds the cross-team sweep didn't make:** goals, decisions, certificates, weekly reviews, updates, exports, files,
  check-ins, away days, notifications, devices and sign-in methods. Their routes are in the 401 sweep and their own
  step tests check other teams get 404.

## 6. For you

- **Before real payments:** the guide suggests paying an independent security reviewer to test staging. This document
  is not that; it is a second pass by the same kind of tool that wrote the code.
- **E4:** decide whether applicants should confirm their email address before any email goes to it. That stops the
  abuse entirely, at the cost of one more step for real applicants.
- **You check (from the guide):** tag v2.0.0 and open team creation to the waitlist.
