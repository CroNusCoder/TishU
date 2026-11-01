# Load test report

**Run on staging, 1 Nov 2026, 16:05–16:17 IST (10:35–10:47 UTC).** 15 test members used the app normally for 10 minutes, and an admin added a task every 2 minutes. Tool: `pnpm load-test`.

**Result: no failures, and well inside the free plan for this run.** The one thing to watch is daily use: if 15 people worked at this pace for 8 hours straight, requests and rows written would both get close to the free limits. Real use should be much lighter, but this test can't prove that. See [Limits](#against-the-free-plans-limits).

| | |
| --- | --- |
| Requests | 1,256 in 687 s, including setup and cleanup (cap: 10,000) |
| Failed | 0 |
| Share of the daily request limit | 1.3% |
| D1 rows read, whole 24 hours | 38,020, which is about 21 per signed-in request |
| D1 rows written, whole 24 hours | 2,262 |

The two D1 totals are upper limits for this run. They're Cloudflare's 24-hour figures, so they also include today's migrations, your own checks and the cron. The "before" reading came back empty, so nothing could be subtracted. The 21 per request is an estimate, from dividing by the 1,834 session checks those same figures imply.

## Slowest endpoints

Times are from this machine in India to staging and back, so they include the network. They show how long a person waits, not the Worker's CPU time, which wasn't measured. No request failed, so no Worker ran out of CPU.

| Endpoint | Requests | Typical (p50) | Slow (p95) | Slowest |
| --- | ---: | ---: | ---: | ---: |
| `POST /api/tasks/:id/comments` | 9 | 505 ms | 2,003 ms | 2,003 ms |
| `POST /api/join` | 16 | 596 ms | 1,372 ms | 1,372 ms |
| `POST /api/members/:id/revoke` | 15 | 645 ms | 1,319 ms | 1,319 ms |
| `PATCH /api/tasks/:id/checklist/:item` | 16 | 281 ms | 1,201 ms | 1,201 ms |
| `PATCH /api/tasks/:id` | 20 | 324 ms | 1,165 ms | 1,277 ms |
| `GET /api/search` | 16 | 314 ms | 947 ms | 947 ms |
| `GET /api/projects/tree` | 14 | 138 ms | 862 ms | 862 ms |
| `POST /api/checkins` | 11 | 250 ms | 814 ms | 814 ms |
| `POST /api/members` | 15 | 278 ms | 782 ms | 782 ms |
| `POST /api/tasks` | 49 | 357 ms | 769 ms | 930 ms |
| `GET /api/home` | 292 | 194 ms | 662 ms | 2,626 ms |
| `GET /api/team` | 15 | 174 ms | 655 ms | 655 ms |
| `GET /api/tasks` | 25 | 182 ms | 653 ms | 677 ms |
| `GET /api/prompts` | 12 | 132 ms | 516 ms | 516 ms |
| `POST /api/notifications/read-all` | 23 | 140 ms | 502 ms | 833 ms |
| `GET /api/notifications` | 23 | 158 ms | 501 ms | 518 ms |
| `GET /api/notifications/unread` | 292 | 139 ms | 483 ms | 551 ms |
| `GET /api/tasks/:id` | 56 | 377 ms | 407 ms | 474 ms |
| `GET /api/changes` | 294 | 93 ms | 347 ms | 809 ms |
| `GET /api/me` | 15 | 199 ms | 275 ms | 275 ms |
| `GET /api/checkins/today` | 26 | 150 ms | 270 ms | 511 ms |

With so few requests, the p95 of the small rows is just their slowest one. Reading screens are usually under 200 ms. Writes take longer because they save several rows and then notify people.

## D1 rows per request

Staging only reports totals, so these come from the row counter in `apps/worker/test/rows-read.test.ts`, on a test team of 15 people and 150 tasks. The person is an intern with access to one lab, except for the admin rows.

| Request | Rows read | Statements |
| --- | ---: | ---: |
| `/api/changes` (the 30-second poll) | 3–4 | 1 |
| `/api/notifications/unread` | 4 | 2 |
| `/api/notifications` | 5 | 3 |
| `/api/prompts` | 5 | 2 |
| `/api/search` | 13 | 4 |
| `/api/me` | 16 | 3 |
| `/api/checkins/today` | 28 | 4 |
| `/api/team` | 35 | 3 |
| `/api/home` | 50 | 3 |
| `/api/tasks?scope=mine` | 69 | 3 |
| `/api/tasks/:id` | 99 | 12 |
| `/api/tasks?scope=everyone` | 137 | 3 |
| `/api/projects/tree` | 277 | 2 |
| `/api/search`, admin, 30 matches | 322 | 5 |
| `/api/projects/tree`, admin | 393 | 2 |
| `/api/tasks?scope=everyone`, admin | 640 | 3 |

The whole Home screen reads 94 rows, and refetching it after a change reads 82.

On staging, the query that read the most in total was the tasks list, at about 183 rows per run. The access check on a task's project came next, at about 39 rows per run. Nothing stood out as needing a fix.

## Against the free plan's limits

| Limit per day | This run | 15 people at this pace for 8 hours |
| --- | ---: | ---: |
| 100,000 requests, shared with production | 1,256 | about 53,000 |
| 5 million rows read | at most 38,020 | at most about 1.6 million |
| 100,000 rows written | at most 2,262 | at most about 95,000 |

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
