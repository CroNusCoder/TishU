# Load test report

## Step 2.14 · Rows read by each screen (Dec 2026)

**Measured by `apps/worker/test/rows-per-endpoint.test.ts`, which runs on every change.** It loads the seeded sample team (`pnpm db:seed`: 5 people, 9 projects, 11 tasks, 7 skills) and calls each screen's endpoint once, as the owner, who sees the most, and as an intern. The number is D1's own `rows_read`, the one the free plan's 5 million a day counts, including the session check.

**One fix.** The skills list read every tag in the team once for every skill, so it grew with skills × tags: 167 rows here, and thousands for a busy team. Two-column indexes on task tags (migration 0022) make it grow with tags only (90 here), and a task's page now finds its own tags by key. A test adds 120 tags and checks each adds at most 4 rows to the list and nothing to another task's page.

**The rest are explained, not fixed.** Every endpoint over 50 reads a whole-team list or total in one pass, so it grows in step with the team rather than faster. The test holds each to a ceiling of about 1.5 times today's reading, so a change that makes one worse fails the build.

| Endpoint                                | Owner | Intern | Why over 50                                                                                                                                                                                                                                             |
| --------------------------------------- | ----: | -----: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/api/me`                               |    21 |     10 |                                                                                                                                                                                                                                                         |
| `/api/changes?since=1`                  |     3 |      4 |                                                                                                                                                                                                                                                         |
| `/api/home`                             |    16 |     19 |                                                                                                                                                                                                                                                         |
| `/api/notifications`                    |     5 |      5 |                                                                                                                                                                                                                                                         |
| `/api/notifications/unread`             |     4 |      4 |                                                                                                                                                                                                                                                         |
| `/api/team`                             |    15 |     15 |                                                                                                                                                                                                                                                         |
| `/api/devices`                          |    25 |     25 |                                                                                                                                                                                                                                                         |
| `/api/projects/tree`                    |    70 |     66 | Every project, open and overdue counts per project and person, and who has access. One pass over each; grows with projects and people.                                                                                                                  |
| `/api/projects/overlays`                |    58 |     54 | Step 3.06, read only while an overlay is on. Every project, open-task counts per project and person, members, guides, this quarter's goals and their links. One pass over each; grows with projects and people.                                         |
| `/api/projects/history?day=<day>`       |    42 |     38 |                                                                                                                                                                                                                                                         |
| `/api/shipped`                          |    35 |     20 |                                                                                                                                                                                                                                                         |
| `/api/projects/:id`                     |    14 |     10 |                                                                                                                                                                                                                                                         |
| `/api/projects/:id/people`              |    46 |     42 |                                                                                                                                                                                                                                                         |
| `/api/tasks?scope=mine`                 |    48 |     29 |                                                                                                                                                                                                                                                         |
| `/api/tasks?scope=everyone`             |    80 |     29 | The team's task list itself: about one row per task plus its project and assignee.                                                                                                                                                                      |
| `/api/tasks/:id`                        |    87 |     82 | 19 small reads for one page (task, checklist, comments, files, guides, tags, path, who may take it). Only "who may take it" reads the whole team, once.                                                                                                 |
| `/api/search?q=problem`                 |    69 |     31 | The matches, then each matching task's row. Capped by the result limit.                                                                                                                                                                                 |
| `/api/prompts`                          |    55 |     25 | The prompts with their current version, plus how many visible tasks use each.                                                                                                                                                                           |
| `/api/guides`                           |    14 |     10 |                                                                                                                                                                                                                                                         |
| `/api/templates`                        |    37 |     33 |                                                                                                                                                                                                                                                         |
| `/api/checkins/today`                   |    21 |     36 |                                                                                                                                                                                                                                                         |
| `/api/handover/wrap-up`                 |    10 |     10 |                                                                                                                                                                                                                                                         |
| `/api/team/health`                      |     3 |      – |                                                                                                                                                                                                                                                         |
| `/api/members`                          |    59 |      – | Admin screen: every member, their project grants and their session counts.                                                                                                                                                                              |
| `/api/members/options`                  |    22 |      – |                                                                                                                                                                                                                                                         |
| `/api/members/:id/handover`             |    72 |      – | The person's open work and owned branches, plus everyone who may take each piece.                                                                                                                                                                       |
| `/api/projects/owners`                  |    14 |      – |                                                                                                                                                                                                                                                         |
| `/api/availability?from=<day>&to=<day>` |     6 |      – |                                                                                                                                                                                                                                                         |
| `/api/skills`                           |    90 |      – | Every skill with a count of visible tasks tagged with it. Was 167 before this step's index fix.                                                                                                                                                         |
| `/api/skills/map`                       |    91 |      – | Everyone's top skills, from the team's approved, tagged tasks.                                                                                                                                                                                          |
| `/api/skills/people/:id`                |    66 |      – | One person's skills, from the team's approved, tagged tasks.                                                                                                                                                                                            |
| `/api/handover/:id`                     |    52 |      – | The person's open work, reviews and owned branches.                                                                                                                                                                                                     |
| `/api/certificates`                     |     5 |      – |                                                                                                                                                                                                                                                         |
| `/api/certificates/settings`            |     5 |      – |                                                                                                                                                                                                                                                         |
| `/api/certificates/facts?memberId=:id`  |    74 |      – | Counts and highlights from one person's finished tasks, for the certificate form.                                                                                                                                                                       |
| `/api/risk`                             |   103 |      9 | Step 4.07: open tasks due within a week, with their checklists, comments, hand-ins, review rounds, the assignees' away days and last 90 days of finished tasks, and blocked check-ins. Grouped queries, one pass each; grows with the team's open work. |
| `/api/updates`                          |     5 |      2 |                                                                                                                                                                                                                                                         |
| `/api/updates/facts?month=<month>`      |   126 |     11 | Step 4.08: the month's approved, due and next-month tasks with their projects, the quarter's goals and the month's decisions. Opened by an owner a few times a month, when writing an update.                                                           |

**Step 3.07: the map's history, written once a day.** The cron run stores one row per project per team day, and D1 counts each row and its primary-key entry: 18 rows written and 61 read for the seeded team's 9 projects (`map-history.test.ts` measures it). A 200-project team writes about 400 rows a day, and about as many again once the oldest day starts being deleted after 180 days (deletes count as writes): under 1% of the 100,000 the free plan allows. Its 180 days of history is about 36,000 rows. The deletes happen in the same run, 1,000 at most at a time.

**Against the daily limit.** The heaviest screen, a task's page, reads under 100 rows. Even 15 people opening 300 task pages each in a day would read about 450,000 rows, under a tenth of the 5 million.

**Not run in this step: the 10-minute run on staging.** `pnpm load-test` signs in with the local-only dev sign-in, and staging uses Google, which a script can't. Running it against staging needs a test path for sign-in first; until then it runs against `pnpm dev` and the figures below, from 1 Nov, are the last staging run.

## Step 3.08 · Live updates (Dec 2026)

One tab open for an hour with nothing changing, measured by `apps/web/src/lib/live.test.ts`:

|                                                   | Worker requests an hour | Socket messages an hour |
| ------------------------------------------------- | ----------------------: | ----------------------: |
| Before: the 30-second change poll                 |                     121 |                       0 |
| After: the live socket and a 5-minute safety poll |                      15 |                72 pings |

The room answers pings itself without waking, and Durable Objects bill incoming socket messages at 20 to 1, so the
pings come to under 4 request units an hour. Each change still costs one change poll and the refetch it leads to,
as before, but it arrives in about a second. For 15 people with one tab each for 8 hours, the poll alone was about
14,500 Worker requests a day; with the socket it is about 1,800, plus about 430 Durable Object request units.

## Staging run, 1 Nov 2026

**Run on staging, 1 Nov 2026, 16:05–16:17 IST (10:35–10:47 UTC).** 15 test members used the app normally for 10 minutes, and an admin added a task every 2 minutes. Tool: `pnpm load-test`.

**Result: no failures, and well inside the free plan for this run.** The one thing to watch is daily use: if 15 people worked at this pace for 8 hours straight, requests and rows written would both get close to the free limits. Real use should be much lighter, but this test can't prove that. See [Limits](#against-the-free-plans-limits).

|                                  |                                                           |
| -------------------------------- | --------------------------------------------------------- |
| Requests                         | 1,256 in 687 s, including setup and cleanup (cap: 10,000) |
| Failed                           | 0                                                         |
| Share of the daily request limit | 1.3%                                                      |
| D1 rows read, whole 24 hours     | 38,020, which is about 21 per signed-in request           |
| D1 rows written, whole 24 hours  | 2,262                                                     |

The two D1 totals are upper limits for this run. They're Cloudflare's 24-hour figures, so they also include today's migrations, your own checks and the cron. The "before" reading came back empty, so nothing could be subtracted. The 21 per request is an estimate, from dividing by the 1,834 session checks those same figures imply.

## Slowest endpoints

Times are from this machine in India to staging and back, so they include the network. They show how long a person waits, not the Worker's CPU time, which wasn't measured. No request failed, so no Worker ran out of CPU.

| Endpoint                               | Requests | Typical (p50) | Slow (p95) |  Slowest |
| -------------------------------------- | -------: | ------------: | ---------: | -------: |
| `POST /api/tasks/:id/comments`         |        9 |        505 ms |   2,003 ms | 2,003 ms |
| `POST /api/join`                       |       16 |        596 ms |   1,372 ms | 1,372 ms |
| `POST /api/members/:id/revoke`         |       15 |        645 ms |   1,319 ms | 1,319 ms |
| `PATCH /api/tasks/:id/checklist/:item` |       16 |        281 ms |   1,201 ms | 1,201 ms |
| `PATCH /api/tasks/:id`                 |       20 |        324 ms |   1,165 ms | 1,277 ms |
| `GET /api/search`                      |       16 |        314 ms |     947 ms |   947 ms |
| `GET /api/projects/tree`               |       14 |        138 ms |     862 ms |   862 ms |
| `POST /api/checkins`                   |       11 |        250 ms |     814 ms |   814 ms |
| `POST /api/members`                    |       15 |        278 ms |     782 ms |   782 ms |
| `POST /api/tasks`                      |       49 |        357 ms |     769 ms |   930 ms |
| `GET /api/home`                        |      292 |        194 ms |     662 ms | 2,626 ms |
| `GET /api/team`                        |       15 |        174 ms |     655 ms |   655 ms |
| `GET /api/tasks`                       |       25 |        182 ms |     653 ms |   677 ms |
| `GET /api/prompts`                     |       12 |        132 ms |     516 ms |   516 ms |
| `POST /api/notifications/read-all`     |       23 |        140 ms |     502 ms |   833 ms |
| `GET /api/notifications`               |       23 |        158 ms |     501 ms |   518 ms |
| `GET /api/notifications/unread`        |      292 |        139 ms |     483 ms |   551 ms |
| `GET /api/tasks/:id`                   |       56 |        377 ms |     407 ms |   474 ms |
| `GET /api/changes`                     |      294 |         93 ms |     347 ms |   809 ms |
| `GET /api/me`                          |       15 |        199 ms |     275 ms |   275 ms |
| `GET /api/checkins/today`              |       26 |        150 ms |     270 ms |   511 ms |

With so few requests, the p95 of the small rows is just their slowest one. Reading screens are usually under 200 ms. Writes take longer because they save several rows and then notify people.

## D1 rows per request

Staging only reports totals, so these come from the row counter in `apps/worker/test/rows-read.test.ts`, on a test team of 15 people and 150 tasks. The person is an intern with access to one lab, except for the admin rows.

| Request                             | Rows read | Statements |
| ----------------------------------- | --------: | ---------: |
| `/api/changes` (the 30-second poll) |       3–4 |          1 |
| `/api/notifications/unread`         |         4 |          2 |
| `/api/notifications`                |         5 |          3 |
| `/api/prompts`                      |         5 |          2 |
| `/api/search`                       |        13 |          4 |
| `/api/me`                           |        16 |          3 |
| `/api/checkins/today`               |        28 |          4 |
| `/api/team`                         |        35 |          3 |
| `/api/home`                         |        50 |          3 |
| `/api/tasks?scope=mine`             |        69 |          3 |
| `/api/tasks/:id`                    |        99 |         12 |
| `/api/tasks?scope=everyone`         |       137 |          3 |
| `/api/projects/tree`                |       277 |          2 |
| `/api/search`, admin, 30 matches    |       322 |          5 |
| `/api/projects/tree`, admin         |       393 |          2 |
| `/api/tasks?scope=everyone`, admin  |       640 |          3 |

The whole Home screen reads 94 rows, and refetching it after a change reads 82.

On staging, the query that read the most in total was the tasks list, at about 183 rows per run. The access check on a task's project came next, at about 39 rows per run. Nothing stood out as needing a fix.

## Against the free plan's limits

| Limit per day                            |       This run | 15 people at this pace for 8 hours |
| ---------------------------------------- | -------------: | ---------------------------------: |
| 100,000 requests, shared with production |          1,256 |                       about 53,000 |
| 5 million rows read                      | at most 38,020 |          at most about 1.6 million |
| 100,000 rows written                     |  at most 2,262 |               at most about 95,000 |

The 8-hour figures are simple scaling, and they overstate things: the test kept all 15 people active the whole time, each doing something every minute or so, and the writes include setup and everything else that happened today. They're the worst case, not a forecast.

Rows written is the one to check first if the limits are ever a problem. After launch, compare the real numbers in the Cloudflare dashboard (Storage & Databases → D1 → Metrics).

## One thing this showed

**Nearly every poll caused a refetch: 292 of 294.** Any change by anyone marks the whole team as changed, so everyone's next poll refetches Home and the bell (82 rows). That's the design from Step 13 and it's fine at this size, but it's why reads grow with how busy the team is. A busy team pays for it more than a quiet one. If reads ever become a problem, this is the place to start, by marking changes per project instead of per team.

## What this test didn't cover

- **Worker CPU time.** This run shows no failures, not how close each request came to the 10 ms limit. Step 16 measured push separately.
- **Attachments.** Nobody uploaded a file.
- **Push.** The test members had no subscribed devices, so no pushes were sent to them. The admins' real devices did get "joined the team" notifications.
- **Devices on slow connections,** and real browsers: the script calls the API directly.

## Clean-up

All 15 test members were revoked and the project was archived, which the staging database confirmed afterwards. Their rows remain there, as nothing deletes them. "Load Test Admin" stays until it's revoked on the Members screen, because the script can't revoke its own account.
