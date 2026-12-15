# Scale check (step 5.09)

What one TishU database holds after a year of a busy team, what each screen reads, how that grows, and the plan for
when one database is no longer enough. Measured locally on 15 Dec 2026. The staging run the guide asks for (300 teams,
200 people for 20 minutes) needs the paid Workers plan and is the founder's; it is set out at the end.

## In short

- **A busy team of 10 adds about 8.5 MB a year** (0.7 MB a month). D1's limit is 10 GB a database on the paid plan, so
  one database holds about **1,100 team-years**. With every team as busy as the seed, that's about 1,100 teams for a
  year, or about 550 for two.
- **Act at 600 active teams, or when the database passes 6 GB**, whichever comes first. The monitor (step 5.08) already
  alerts at 70% of the size limit. The work below takes about two weeks, so start then, not at the alert.
- **Rows read are not the worry.** A person uses about 23,000 rows a working day (estimate below), about 5 million a
  month for a team of 10. The paid plan includes 25 billion rows a month, which is about 5,000 such teams.
- **On the free plan the daily 5 million rows read run out at about 20 teams of 10.** Move to the paid plan before
  opening sign-ups (that's already on the founder list).
- **Most screens read under 200 rows. Seven don't**, listed below with what they grow with. None of them grows with a
  team's history except the owner reports and the skill list, which read a year on purpose.

## How it was measured

`apps/worker/test/scale.test.ts`, run with every change: it loads two synthetic teams from
`apps/worker/src/db/scale-seed.ts` (10 people, 12 projects, 1,500 tasks over 365 days with checklists, comments, skill
tags, daily check-ins, notifications, the activity log and the map's daily history; about 6 open tasks a person), signs
in as the owner and as a member, and calls each screen's endpoint once. The count is D1's own `rows_read`, the one the
free plan's limit and the paid plan's bill count, including the session check. The second team is there so a query
that reads past its own team shows up.

Rows one team adds: 1,500 tasks, 1,500 skill tags, 3,000 checklist items, 3,000 comments, 4,500 activity-log rows,
3,000 notifications, 1,566 check-ins, 4,380 map history rows, about 22,500 in all. Bytes: 8,552,448 and 8,499,200
for the two teams (indexes included).

## Rows read per request

Warm: after the day's first look, which keeps two running counts (below). The test fails if any endpoint goes over
200, or over its own ceiling where it has one.

| Who | Endpoint | Rows read | Statements | ms (local) |
|---|---|---|---|---|
| owner | `/api/me` | 29 | 3 | 11 |
| owner | `/api/changes?since=1` | 3 | 1 | 7 |
| owner | `/api/home` | 19 | 4 | 13 |
| owner | `/api/risk` | 1058 | 10 | 25 |
| owner | `/api/notifications` | 4 | 3 | 10 |
| owner | `/api/notifications/unread` | 4 | 2 | 8 |
| owner | `/api/team` | 185 | 7 | 18 |
| owner | `/api/devices` | 34 | 2 | 8 |
| owner | `/api/projects/tree` | 435 | 11 | 16 |
| owner | `/api/projects/overlays` | 185 | 8 | 13 |
| owner | `/api/projects/history?day=<day>` | 57 | 5 | 11 |
| owner | `/api/shipped` | 19 | 3 | 10 |
| owner | `/api/projects/:id` | 18 | 3 | 9 |
| owner | `/api/projects/:id/people` | 78 | 4 | 11 |
| owner | `/api/tasks?scope=mine` | 102 | 6 | 16 |
| owner | `/api/tasks?scope=everyone` | 336 | 8 | 20 |
| owner | `/api/tasks/:id` | 126 | 22 | 32 |
| owner | `/api/search?q=landing` | 393 | 10 | 25 |
| owner | `/api/prompts` | 20 | 4 | 11 |
| owner | `/api/guides` | 18 | 3 | 10 |
| owner | `/api/templates` | 42 | 7 | 14 |
| owner | `/api/checkins/today` | 39 | 5 | 13 |
| owner | `/api/handover/wrap-up` | 16 | 2 | 8 |
| owner | `/api/team/health` | 4 | 2 | 7 |
| owner | `/api/members` | 112 | 4 | 10 |
| owner | `/api/members/options` | 28 | 2 | 8 |
| owner | `/api/members/:id/handover` | 221 | 10 | 21 |
| owner | `/api/projects/owners` | 25 | 2 | 11 |
| owner | `/api/availability?from=<day>&to=<day>` | 6 | 2 | 8 |
| owner | `/api/skills` | 4554 | 3 | 11 |
| owner | `/api/skills/map` | 5939 | 4 | 13 |
| owner | `/api/skills/people/:id` | 3544 | 4 | 11 |
| owner | `/api/handover/:id` | 113 | 6 | 15 |
| owner | `/api/certificates` | 5 | 2 | 7 |
| owner | `/api/certificates/settings` | 5 | 2 | 8 |
| owner | `/api/certificates/facts?memberId=:id` | 6607 | 5 | 15 |
| owner | `/api/updates` | 5 | 2 | 7 |
| owner | `/api/updates/facts?month=<month>` | 313 | 10 | 27 |
| member | `/api/me` | 16 | 3 | 12 |
| member | `/api/changes?since=1` | 4 | 1 | 5 |
| member | `/api/home` | 50 | 9 | 21 |
| member | `/api/risk` | 12 | 2 | 7 |
| member | `/api/notifications` | 108 | 3 | 11 |
| member | `/api/notifications/unread` | 8 | 2 | 7 |
| member | `/api/team` | 185 | 7 | 18 |
| member | `/api/devices` | 28 | 2 | 8 |
| member | `/api/projects/tree` | 435 | 11 | 13 |
| member | `/api/projects/overlays` | 180 | 8 | 12 |
| member | `/api/projects/history?day=<day>` | 52 | 5 | 9 |
| member | `/api/shipped` | 14 | 3 | 9 |
| member | `/api/projects/:id` | 13 | 3 | 7 |
| member | `/api/projects/:id/people` | 73 | 4 | 9 |
| member | `/api/tasks?scope=mine` | 99 | 8 | 19 |
| member | `/api/tasks?scope=everyone` | 120 | 8 | 17 |
| member | `/api/tasks/:id` | 121 | 22 | 31 |
| member | `/api/search?q=landing` | 668 | 10 | 23 |
| member | `/api/prompts` | 15 | 4 | 10 |
| member | `/api/guides` | 13 | 3 | 8 |
| member | `/api/templates` | 37 | 7 | 21 |
| member | `/api/checkins/today` | 51 | 4 | 9 |
| member | `/api/handover/wrap-up` | 16 | 2 | 7 |

**The first look of the day.** Two counts are kept on each member so later reads stop early:
- **Check-in streaks** (`members.streak_anchor`): where a person's streak stood on their last check-in before today.
  The first count after a deploy, or after someone's away days or the team's working days change, reads up to a year
  of that person's check-ins: 1,750 rows for `/api/team` the first time for this seed. Later counts read the last few
  days. A streak's anchor is refreshed once a week.
- **Late finishes on the risk list** (`members.late_record`): each person's finished and late tasks over 90 days,
  counted once a day. The day's first `/api/risk` read 1,787 rows; later ones read about 1,060. A task finished today
  counts from tomorrow.

### Over 200, and why

| Endpoint | Rows | Grows with | What would bring it under 200 |
|---|---|---|---|
| `/api/risk` (owner) | 1,060 | Tasks due in the next week or late (about 65 here), each with its checklist, comments, submissions and reviews | A cached risk list, refreshed by the cron every 15 minutes |
| `/api/projects/tree` | 435 | Open tasks per project, and the last 5 days of comments and check-ins | Open counts kept per project, changed with each task write |
| `/api/tasks?scope=everyone` (owner) | 336 | Every open task in the team plus 14 days of finished ones | Paging the board's columns |
| `/api/search` | 393 / 668 | Search-index entries for the words typed, then the hits the person can see | A visible-projects column in the search index |
| `/api/members/:id/handover` (owner) | 221 | A person's open tasks and their last 30 days | Fine as it is: used when someone leaves |
| `/api/skills` | 4,554 | Every skill tag ever | A task count kept on each skill |
| `/api/skills/map`, `/api/skills/people/:id`, `/api/certificates/facts`, `/api/updates/facts` | 312 to 6,607 | A person's or the team's whole year, on purpose | Fine as they are: owner reports, opened a few times a month |

The guide's limit, "no endpoint in normal use reads more than 200 rows", is **not met** by the first five. They are
normal use and are listed in the test with ceilings about 1.5 times what was measured, so a change that makes them
worse fails. What they read grows with a team's open work and recent activity, not with its history, so a team's
second year costs no more than its first. The fixes in the last column each add a kept count that every write has to
keep right, so I've left them until the staging run shows they matter. At the paid plan's price, the risk list read
10 times a day by 2 leads costs about $0.0006 a month per team.

### What changed to get here

- **Indexes** (migration `0044`): tasks by team, status, project and assignee (covering, so open-task counts never
  touch the table); by team, assignee and status; by team, status and finish time; by team and reviewer; comments by
  task and time; checklist items by task with `done`; notifications by member.
- **Queries that walked a year of finished tasks now read only open ones**: `status IN (open statuses)` rather than
  `status <> 'done'`, and hints where SQLite's planner, which has no statistics on D1, picked the wrong index
  (`INDEXED BY`, and a unary `+` on columns that should filter but not choose the index). These live in
  `apps/worker/src/lib/open-tasks.ts` and `query-hints.ts`, with a comment at each use.
- **The task list** holds open tasks and the last 14 days of finished ones. Older finished tasks load 50 at a time
  with "Show older done tasks", by when they were finished and then by id, so tasks closed together are neither
  skipped nor shown twice.
- **Task summaries** are read without joins and their projects, people and prompts looked up once per list.
- **Streaks and late finishes** keep their running counts on the member, as above.

## Growth

| | Per team of 10, per month | Paid plan includes | Teams before paying more |
|---|---|---|---|
| Rows read | about 5 million (estimate) | 25 billion a month, then $0.001 a million | about 5,000 |
| Rows written | about 45,000 (estimate) | 50 million a month, then $1.00 a million | about 1,100 |
| Storage | 0.7 MB more each month | 5 GB, then $0.75 a GB-month | about 600 teams a year in |

D1 prices and limits are from Cloudflare's D1 pricing and limits pages, read 15 Dec 2026.

The estimates assume a working day per person of about 20 home screens, 10 maps, 10 task lists, 30 task details,
5 searches, 20 notification reads, 3 team screens and 1,000 change checks (every 30 seconds while open), using the
member's numbers above, which comes to about 23,000 rows read; and about 200 rows written (tasks, comments, check-ins,
notifications, the activity log and the map's history). The staging run replaces these with real counts.

**Cost per active team.** D1 alone, a team in its second year: about $0.005 for reads, $0.045 for writes and $0.006
for storage a month once past the included amounts, about **$0.06 a month**. Worker requests, Durable Objects (the
team's live updates) and R2 are not in this figure: the staging run's analytics give them.

## When one database fills up

What fills it, in order: map history (one row per project a day), the activity log, notifications, comments, tasks.
Two cheap steps buy time before any move:
1. **Prune**: notifications older than 90 days, and map history older than a year kept one day a week. Together about
   a third of a team's rows. About 2 days of work, and it changes no screen anyone uses.
2. **Delete teams that stopped**: an owner's team deletion already removes every row 30 days after they ask (step
   5.06). Teams that stop paying and never delete aren't removed yet; deleting those after a set time would keep the
   database to active teams. That's a policy for you to set before it's built.

Then one of these:

| Option | What it is | Work | Trade-offs |
|---|---|---|---|
| **A. A few D1 databases, teams spread across them** | 4 to 8 bound databases; each team lives in one, chosen when it's made; a small directory database maps team to shard | About 2 weeks: a `dbFor(team)` lookup in every route (they all already take the session's team), migrations run on each shard, backups per shard, the operator console reads the directory | Stays on D1 and Workers. Each shard is still 10 GB, so 8 shards is about 8,800 team-years. Cross-team reads (operator console totals, the waitlist) read the directory or every shard |
| **B. A database per team** | A Durable Object per team with its own SQLite storage (10 GB each), holding that team's tables | About 4 to 6 weeks: every query moves into the team's object, migrations run lazily per object, backups and the data export change | No size ceiling that matters and teams can't read each other's rows by mistake. Every request goes through the team's object (one location), and operator-wide queries need a separate summary |
| **C. Another database** | Postgres through Hyperdrive | About 4 weeks: Drizzle schema to Postgres, every raw SQL query checked, migrations, backups, local dev | No 10 GB limit, a planner with statistics. A monthly bill from the database provider, and every request crosses to another network |

**Recommended: A**, when the database passes 6 GB or 600 active teams. It's the least work, keeps everything on
Cloudflare, and the code already passes the team to every query. B is the better end state past a few thousand teams.

## The staging run (founder)

The guide's run needs the paid Workers plan and staging. Nothing here has touched staging.
1. On the paid plan, write the teams: `pnpm db:seed-scale --teams 300 --out scale` makes `scale-001.sql` to
   `scale-030.sql` (about 60 MB each, 10 teams each).
2. Apply each to staging: `pnpm --filter @tishu/worker exec wrangler d1 execute DB --env staging --remote
   --file=../../scale-001.sql`, and so on. Synthetic people use `@example.test` addresses, so no email can reach anyone.
3. Load: `pnpm load-test` needs a test sign-in path on staging first (docs/load-report.md says why). With it, run 200
   people for 20 minutes.
4. Read the Cloudflare dashboard for D1 rows read and written, database size, Worker requests and Durable Object
   requests, and replace the estimates above.
5. Delete the synthetic teams afterwards: their slugs start with `scale-team-`.

**You check:** read this page and decide the team count at which to start option A (my suggestion: 600 active teams
or 6 GB).
