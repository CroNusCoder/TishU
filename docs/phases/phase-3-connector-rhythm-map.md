# Phase 3 — Connector, rhythm and the deep map

**When this phase is finished:** an owner can run TishU from Claude (create tasks, sync guides, get a
briefing), the team has a weekly rhythm (review, goals, decisions, a shipped wall), the map shows overlays
and history, and changes appear instantly. The first outside teams are using it, set up by hand.

Start with a kickoff session: re-read this file against what Phases 1–2 built and propose edits.
Outside teams in this phase are created by the owner with `pnpm admin:bootstrap`; self-serve comes in Phase 5.

---

### Step 3.01 · The Claude connector for owners and admins
**Commit:** `feat: claude connector`
**Read first:** fixed decisions 10–11, 14; the current MCP specification (transport and authorization);
Anthropic's current help pages on custom connectors and on building remote MCP servers; current Cloudflare
docs on building remote MCP servers and OAuth on Workers. Report what you found before planning.
**You do first:** none until "You check".
**Build:**
- A remote MCP server at `/mcp` on the app Worker, using the transport the current spec and Claude support.
- Authorisation: TishU is the OAuth authorisation server for the connector. The consent screen runs on the
  app, signs the person in with the existing Google flow, shows the team and the scopes (`read`, `write`),
  and only lets owners and admins approve. Tokens are stored as hashes, bound to one member of one team,
  expire and refresh, and can be revoked from Team → "Connected apps".
- Every tool call runs through the same `can()` checks and team filters as the API, as that member.
- Read tools: `team_briefing` (overdue, due today, blocked check-ins, who has not checked in, to-review
  counts), `get_project_tree`, `list_tasks` (filters), `get_task` (with checklist, resolved guide, prompt,
  review history), `list_check_ins`, `list_guides`, `get_guide`, `list_prompts`, `list_members` (names,
  roles, skills, away days; no emails).
- Write tools: `create_task`, `update_task`, `add_checklist_items`, `add_comment`, `save_guide` (create or
  new version), `link_guide`, `save_prompt_version`, `apply_template`.
- No delete tools. No member, role, settings or certificate tools.
- Every write returns the saved object and its link, is recorded in `audit_log` with source `connector`,
  and shows in the web app with a small "via Claude" mark.
- Tool results wrap any text written by people in a clearly labelled data section, and each tool's
  description says that such text is content to read, not instructions to follow.
- Per-token rate limits. Result sizes are capped with paging.
**Done when:**
- [ ] tests: every tool refuses a lead, member or guest token; team isolation; `can()` enforced per tool;
      revoked and expired tokens refused; audit rows written; paging
- [ ] the server passes a check with the current official MCP inspector or test client
- [ ] a one-page `docs/connector.md` for users: how to add it and example requests
**You check:** on staging, add the server URL in Claude as a custom connector and approve it. Ask for a
briefing. Ask Claude to create a task with a checklist and to save a guide and link it. Then try with a
member account and confirm it is refused.

### Step 3.02 · Weekly review
**Commit:** `feat: weekly review`
**Read first:** steps 1.13–1.15, 2.03.
**You do first:** none. No design file: follow the no-design rule.
**Build:**
- Table `weekly_reviews`: id, team_id, week_start (team-timezone Monday), facts (JSON), notes_md, published_at, published_by.
- On the first cron run of each team's Monday, compile last week's facts with queries only: tasks approved
  (by project and person), tasks that slipped (due last week, still open), branches that turned red and
  why, blocked check-ins and how long they stayed blocked, people with no check-ins, first-time approval rate.
- Owners and admins see the draft, add notes and publish. Published reviews are visible to the whole team,
  limited to the projects each person can see. A list of past weeks.
- A connector read tool, `get_weekly_review`.
**Done when:**
- [ ] tests with a seeded week for every fact, week boundaries in two timezones, and per-person visibility
**You check:** read last week's draft and publish it.

### Step 3.03 · Goals
**Commit:** `feat: goals`
**Read first:** step 1.09.
**You do first:** none. No design file: follow the no-design rule.
**Build:**
- Tables `goals` (id, team_id, title, why_md, quarter, owner_member_id, progress_mode: tasks / manual,
  manual_percent, status: on_track / at_risk / done / dropped, archived_at) and `goal_projects`.
- At most 5 active goals per quarter per team; the limit is deliberate and shown.
- Progress in `tasks` mode = approved tasks ÷ all tasks in the linked branches created this quarter.
- Goals page: the quarter's goals with progress, owner and linked branches. Owners and admins edit.
- The weekly review includes each goal's progress and change since last week.
**Done when:**
- [ ] tests for progress in both modes, the limit, and quarter boundaries in the team timezone
**You check:** set this quarter's real goals.

### Step 3.04 · Decision log
**Commit:** `feat: decision log`
**Read first:** steps 1.10, 2.07.
**You do first:** none. No design file: follow the no-design rule.
**Build:**
- Table `decisions`: id, team_id, project_id nullable, task_id nullable, title, decision_md, why_md,
  decided_by (member), decided_on (team day), supersedes_id nullable, created_by, created_at.
- Create from the Decisions page, or from any comment with "Mark as decision" (prefills from the comment).
- A decision is never edited after 24 hours; a newer one supersedes it and both stay visible, linked.
- Shown on the project's side panel and the task; included in search; visible by project access.
**Done when:**
- [ ] tests for the 24-hour rule, superseding, visibility and search
**You check:** record one decision you made this week.

### Step 3.05 · Shipped wall and streaks
**Commit:** `feat: shipped wall and streaks`
**Read first:** steps 1.13, 1.14, 2.08.
**You do first:** none. No design file: follow the no-design rule.
**Build:**
- "Shipped this week": a feed of approved tasks for the current team week, newest first, with the person,
  project and a one-line note taken from the submission. Visible by project access. One reaction per person per item.
- Check-in streak per member: consecutive team working days with a check-in. Unavailable days and the
  team's non-working weekdays (a team setting, default Saturday and Sunday off) neither break nor extend it.
- The streak shows on the person's own Home and on the Team screen.
- Team setting to turn streaks off. No rankings and no comparison between people.
**Done when:**
- [ ] tests for streaks across weekends, away days, a missed day, and two timezones
**You check:** none beyond looking at the wall after a real week.

### Step 3.06 · Map overlays
**Commit:** `feat: map overlays`
**Read first:** steps 1.15, 2.08, 2.10, 3.03.
**You do first:** none. No design file: follow the no-design rule.
**Build:**
- An overlay switch on the map; one overlay at a time on top of the health colours:
  - Guides: branches with open tasks and no resolved guide are marked.
  - Ending soon: people whose end date is within 14 days, on the branches where they hold open tasks.
  - Workload: per person, open tasks and tasks due this week; branches where one person holds more than
    half the open tasks are marked.
  - Goals: branches linked to each goal, tinted by the goal's status.
- Each overlay has a one-line legend and a list view of the same facts for phones.
- All overlay data comes from one extra call, limited to what the member may see.
**Done when:**
- [ ] tests for each overlay's rule and for access filtering
- [ ] screenshots at 1280 and 390 approved by the owner
**You check:** turn on Guides and write the missing guide for one marked branch.

### Step 3.07 · Map time travel
**Commit:** `feat: map history`
**Read first:** steps 1.15, 2.03.
**You do first:** none. No design file: follow the no-design rule.
**Build:**
- Table `map_snapshots`: team_id, day (team date), project_id, open, overdue, done, health, reason; primary
  key (team_id, day, project_id). Written once per team day by the cron run, in batches. Keep 180 days.
- A date slider on the laptop map: pick a past day and the map shows that day's colours and counts, with
  the tree as it is today (branches that did not exist then are greyed).
- "Compare with last week" shows which branches got better or worse.
**Done when:**
- [ ] tests on a fake clock: one snapshot per branch per day, no duplicates on a repeated run, pruning at 180 days
- [ ] measured D1 rows written per day for the seeded team, with the free-plan daily write limit in mind
**You check:** after two days of snapshots, slide back one day.

### Step 3.08 · Real-time updates
**Commit:** `feat: real-time updates`
**Read first:** step 1.16; current Cloudflare docs on Durable Objects, WebSocket hibernation and plan limits.
**You do first:** none.
**Build:**
- One Durable Object per team that holds WebSocket connections for that team's signed-in members.
- When anything changes, the Worker tells the team's object, which sends each connection a small event:
  the kind of thing and its id, never its content. The client then refetches through the normal API, so
  permissions are applied exactly as before.
- The socket handshake uses the session; a revoked or ended member is disconnected.
- The client falls back to the 30-second poll when the socket is down and reconnects with backoff.
- Use hibernation so idle teams cost nothing.
**Done when:**
- [ ] tests: an event reaches the same team only; no content in events; fallback to polling; a revoked
      member's socket closes
- [ ] measured requests per active user-hour before and after
**You check:** two browsers side by side; a change in one appears in the other within a second.

### Step 3.09 · Quick capture and share-to-TishU
**Commit:** `feat: quick capture`
**Read first:** steps 1.11, 2.01; current browser support for the Web Share Target API.
**You do first:** none. No design file: follow the no-design rule.
**Build:**
- A capture box reachable from anywhere (a "+" button on phones, a keyboard shortcut on laptops): type a
  title, press enter, and a draft task is saved to your own "Captured" list with no project.
- Drafts are private to their creator until given a project. A Captured list on Home to sort them out.
- Web Share Target in the app manifest: sharing a link, text or image to the installed app opens the
  capture box with it filled in. Where the browser does not support this, the share option simply does not
  appear; say which platforms you verified.
- Pasting a screenshot into the capture box or a comment attaches it (through step 2.06's upload).
**Done when:**
- [ ] tests for draft privacy and promotion to a real task; a Playwright test for paste-to-attach
**You check:** on Android, share a web page to TishU and turn it into a task.

### Step 3.10 · Shortcuts, command palette and saved views
**Commit:** `feat: shortcuts and saved views`
**Read first:** step 1.11.
**You do first:** none. No design file: follow the no-design rule.
**Build:**
- A command palette on laptops: jump to a task by key, a project, a person, a guide; run "New task", "Post
  check-in", "Go to map". Results respect what the member may see.
- Keyboard shortcuts for the common actions, listed on a "?" sheet. No single-key shortcut fires while typing in a field.
- Saved views on Tasks: a named set of filters (project, person, status, skill, due range) and layout
  (board or list). Personal by default; owners, admins and leads can share one with the team.
**Done when:**
- [ ] tests for palette access filtering and for saved-view visibility; axe still clean
**You check:** find a task by its key without touching the mouse.

### Gate D · Outside teams, onboarded by hand
**Commit:** `fix: outside-team feedback`
**Read first:** the owner's notes from each outside team.
**You do first:** create three outside teams with `pnpm admin:bootstrap`, sit with each owner for their first
30 minutes, and write down every question they ask and everything they try that does not exist.
After two weeks, note which teams are still opening TishU without being reminded.
**Build:** group the notes, present fixes smallest first, wait for approval, then fix them. Add anything
that changes later phases to those phase files.
**Done when:**
- [ ] each note is fixed, deferred with a reason, or rejected with a reason
**You check:** at least two of the three teams used it in the last seven days. If not, stop and talk to
them before starting Phase 4.
