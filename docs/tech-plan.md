# TishU — Tech Plan (engineering spec)

Source: the "TishU — Tech Stack & Build Plan" doc, 31 Oct 2026, rewritten for building.
Diagrams from that doc are described in words here.

## 1. Summary

TishU is one TypeScript codebase: a web app, a later React Native phone app, and one API, all on Cloudflare.
A single Worker serves the built web app and the `/api/*` routes. D1 holds data, R2 holds files,
KV holds Quick Send clips, and one cron trigger sends reminders. Target running cost: ₹0/month on free tiers.

## 2. Scope of v1 (web)

In:
- **Quick Send**: anonymous, end-to-end encrypted, auto-deleting clipboard (port of the live Worker).
- **Join and members**: admin dashboard, team code + one-time member code, revoke, regenerate, internship end date.
- **Project map**: KovaanOS → Labs → each lab, plus Contest portal and Website & content; who is on what, next deadline.
- **Tasks**: list, board, calendar, task detail with checklist, comments, @mentions and files.
- **Prompts**: library, versions, fill-in-the-blanks copy.
- **Templates** that create a set of tasks at once, and **daily check-ins**.
- **Notifications**: in-app inbox, web push, deadline reminders, 9 AM summary, 7 PM check-in nudge.
- **Search** across everything, **dark mode**, installable web app (PWA).

Out: native apps (later phase), email/WhatsApp/SMS alerts, passwords or Google sign-in,
billing or sign-up for other teams, offline editing.

One team (Kovaan) for now, but every table carries a team so more teams could be added without a rewrite.

## 3. Architecture

- **Clients:** a public PC using Quick Send (no sign-in); laptops and phones using the web app
  (cookie session, service worker shows pushes); later the phone app (bearer token).
- **One Cloudflare Worker** containing:
  - App files: the built React app, served for every non-`/api` path.
  - API (Hono): `/api/*` for sign-in, tasks, prompts, files, search; sends instant pushes.
  - Push sender: Web Push (VAPID) to browsers; later the Expo push API for the phone app.
  - Cron (every 5 minutes): reminders, 9 AM summary, 7 PM nudge, internship end dates.
- **Storage:** D1 (teams, tasks, prompts, alerts, search index), R2 (private attachments),
  KV (Quick Send clips that auto-expire).
- Pushes leave the Worker for the browser's push service (Google, Apple or Mozilla), which delivers them.

## 4. Stack

| Layer | Pick | Why |
| --- | --- | --- |
| Framework | React + Vite | Each design screen maps to a component |
| Routing + data | TanStack Router + TanStack Query | Typed routes; caching and refetch-on-focus |
| Styling | Tailwind CSS + shadcn/ui (Radix) | Accessible parts; design colours as CSS variables, light and dark |
| Installable app | vite-plugin-pwa | Manifest, icons from the logo, service worker for push |
| API | Hono on Workers | Small; typed client so app calls are checked at build time |
| Validation | Zod | One schema checks the form and the request |
| Database | D1 + Drizzle ORM + drizzle-kit | SQLite; migrations in the repo |
| Files | R2 | Served only after an access check |
| Quick Send | KV | The live code, ported |
| Reminders | One Cron Trigger, every 5 minutes | Reminders, summaries, overdue checks |
| Push | Web Push (VAPID) with a WebCrypto implementation | The common `web-push` npm package targets Node |
| Live updates | Cheap polling now; Durable Objects later | See §9 |
| Project map | React Flow + dagre (laptop); fold-open list (phone) | |
| Dates | date-fns + date-fns-tz | Stored UTC, shown IST |
| Tests | Vitest + Playwright | API tests against local D1; Playwright end to end |

## 5. Data model (D1)

Every row belongs to a team; every query filters by the signed-in member's team.

| Table | Key fields | Feeds |
| --- | --- | --- |
| `teams` | id, name, team_code, changed_at, settings (interns_can_edit_prompts default true, interns_can_assign default false) | Join, Admin |
| `members` | team_id, name, email (optional), role (admin / member / intern), ends_on, status, quiet_hours | Admin, Team |
| `member_codes` | member_id, code_hash, expires_at, used_at | Join |
| `sessions` | member_id, token_hash, device_name, last_seen_at, expires_at | Every request |
| `pairing_codes` | member_id, code_hash, expires_at, used_at | Add a device |
| `join_attempts` | ip_or_team_key, window_start, count | Join throttle |
| `projects` | team_id, parent_id, name, status (live / building / planned), sort, archived_at | Project map |
| `project_access` | member_id, project_id | Who sees what |
| `tasks` | project_id, title, details, assignee_id, created_by, status (todo / doing / done), priority (low / normal / high), due_at, prompt_version_id, done_at, archived_at | Home, Tasks, Calendar |
| `checklist_items` | task_id, label, done, sort | Task detail |
| `comments` + `mentions` | task_id, author_id, body; comment_id, member_id | Task detail, alerts |
| `attachments` | task_id, r2_key, filename, size, type, uploaded_by | Files |
| `templates` | title, steps (day offset, title, default assignee, optional prompt), repeat rule | Templates |
| `checkins` | member_id, project_id, day (IST date), done, blocked, next — one per person per day | Check-in, map |
| `prompts` | team_id, title, tag, current_version, archived_at | Prompt library |
| `prompt_versions` | prompt_id, version, body, note, author_id | Versions, fill-in |
| `prompt_answers` | member_id, prompt_id, values (JSON) | "Remember these answers" |
| `notifications` | member_id, kind, title, body, link, read_at | Inbox |
| `push_subscriptions` | member_id, session_id, platform (web / ios / android), web endpoint + keys or Expo token, app version | Push |
| `reminders` | task_id, member_id, fire_at, kind, sent_at | Cron |
| `audit_log` | team_id, actor_id, action, target, at | Admin actions |
| `cron_runs` | name, last_run_at | Health warning |
| `search_index` | FTS5: kind, ref_id, team_id, project_id, text | Search (Week 6) |

Conventions:
- **Time:** UTC epoch milliseconds; shown in IST. A 9 PM IST deadline is 15:30 UTC.
- **IDs:** ULIDs, so links can't be guessed in order.
- **Prompt variables:** anything in `{curly braces}` in the current version; not stored separately.
- **Deletes:** tasks and prompts are archived, not deleted.

## 6. Sign-in

No passwords. Two codes once, then each device holds its own session.

1. **Admin adds a member**: name, role, projects, end date. The server makes a member code like `MGH7-29XK`:
   8 characters from `23456789ABCDEFGHJKMNPQRSTUVWXYZ` (31 letters, no look-alikes). Only an HMAC-SHA-256
   of it (secret `CODE_PEPPER`) is stored. Expires in 48 hours by default. Single use.
2. **Admin sends both codes** with a ready-made message from the dashboard. Team code looks like `KOVAAN-4821`.
3. **Member joins** at `/join`: team code + member code. Server checks team, hash, expiry, unused; marks used.
4. **Session starts**: random 256-bit token in an HttpOnly, Secure, SameSite=Lax cookie; the DB stores only
   its SHA-256. 90 days, sliding, never past the member's end date. The API also accepts
   `Authorization: Bearer <token>` (for the phone app later).
5. **Extra device**: on a signed-in device, Team → Add a device shows a 6-digit pairing code + QR, valid
   5 minutes. The new device gets its own session. No admin step.
6. **Revoke** deletes the member's sessions and push subscriptions. **Regenerate** issues a new code.
7. **Internship ends**: the daily cron run signs out anyone past their end date.

Throttle: 5 failed joins per IP per 15 minutes; 20 per team code per hour.

| Who can | Admin | Member | Intern |
| --- | --- | --- | --- |
| See projects | All | Assigned | Assigned |
| Add and edit prompts | Yes | Yes | Team setting, default on |
| Create tasks for others | Yes | Yes | Team setting, default off |
| Mark own tasks done, comment, check in | Yes | Yes | Yes |
| Add, revoke or regenerate members; manage projects | Yes | No | No |

Checks run in the API on every request, not only in the UI.

iPhone web app: an app added to the Home Screen keeps its own sign-in, separate from Safari. iPhone users
should add TishU to the Home Screen first and join from inside it (or pair it as an extra device).

**Bootstrap:** production starts empty. A script creates the team and the first admin for an environment
and prints a one-time member code for the admin.

## 7. Notifications

Every alert is written to the inbox, then pushed to each device that allowed notifications.

| Event | Who | When |
| --- | --- | --- |
| Task assigned | Assignee | Right away |
| @mention | The person mentioned | Right away |
| Comment on a task | Assignee and creator | Right away |
| Task started or done | Creator | Right away |
| Check-in marked blocked | Admins | Right away |
| Member joined | Admins | Right away |
| Deadline coming | Assignee | 3 hours before (per task) |
| Deadline missed | Assignee and admins | At the deadline, if not done |
| Member code unused | Admins | 6 hours before it expires |
| Check-in nudge | Anyone who hasn't posted | 7 PM IST (13:30 UTC) |
| Daily summary | Everyone | 9 AM IST (03:30 UTC) |

- Nobody is notified of their own action.
- Instant alerts: write the inbox row, then send push inside `ctx.waitUntil`.
- Scheduled alerts: saving a task rewrites its `reminders` rows. The 5-minute cron sends what is due
  (up to 5 minutes late is fine) and marks it sent.
- VAPID key pair as Worker secrets. Subscriptions that return 404 or 410 are deleted.
- Ask permission only from a tap ("Allow notifications"), never on page load.
- Quiet hours per person, default 10 PM–7 AM IST: reminders wait until morning; the inbox still updates.
- Where push works: Chrome/Edge/Firefox on laptops and Android after Allow; iPhone/iPad on iOS 16.4+ only
  when opened from the Home Screen with `display: standalone`. Otherwise the inbox and bell still work.

## 8. Files and search

- **Files:** uploads stream through the Worker into R2 at `team/<id>/task/<id>/<file id>`, max 25 MB.
  Downloads go through `/api/files/<id>` after an access check. No public links.
- **Search:** SQLite FTS5 table updated whenever a task, prompt, comment, check-in or file is saved.
  Prefix matching (`mcq` finds "MCQs"), ranked, filtered to what the member may see, grouped by type.

## 9. Live updates

v1: screens refetch on focus, after the user's own changes, and when a cheap poll says something changed.
Open screens call `GET /api/changes?since=<ms>` every 30 seconds; it reads one row (the team's `changed_at`).
Lists refetch only when it returns `changed: true`. Every write updates `teams.changed_at`.
Later: a Durable Object per team with WebSockets.

## 10. Project map

Projects form a tree through `parent_id`. The Worker rolls up open, overdue and done counts and people
per branch. Laptop: React Flow + dagre wired tree, click a node for a side panel. Phone: fold-open list.
Every team member sees the whole tree: each project's name, status, counts and people. Tasks, comments, files
and check-ins stay limited to the projects they're on.

## 11. Limits that shape the code (Cloudflare free plan, Oct 2026)

| Limit | Value | Consequence |
| --- | --- | --- |
| Worker requests | 100,000/day per account (staging + production share it) | Polls must be cheap; keep load tests small |
| CPU per request and per cron run | 10 ms | No heavy loops in handlers; batch push sends |
| D1 rows read / written | 5 million / 100,000 per day | Indexes on every list query |
| D1 storage | 5 GB | Plenty |
| R2 | 10 GB/month free, no egress fee | 25 MB per file cap |
| KV writes | 1,000/day | Quick Send only |
| Cron triggers | 5 per account | Use one (every 5 minutes) |
| D1 Time Travel | 7 days on free (30 paid) | Plus a weekly export |
| Request body | 100 MB on free domains | 25 MB app cap |

## 12. Security and privacy checklist

Each item needs a test.
- [ ] Member codes random, single-use, expire in 48 h; only their hash stored; joins throttled
- [ ] Session tokens 256-bit random, hashed in DB, sent only as HttpOnly, Secure, SameSite=Lax cookie (or Bearer)
- [ ] Writes check the `Origin` header and require JSON
- [ ] Every query limited to the signed-in team and allowed projects, except the project tree (names, status, counts, people), which is still limited to the team; a cross-team read test must fail
- [ ] Files private; downloads only through the API after an access check
- [ ] All input validated with Zod; comments render as plain text plus @mentions, no raw HTML
- [ ] Strict Content Security Policy, no third-party scripts or trackers
- [ ] VAPID private key and `CODE_PEPPER` only in Worker secrets
- [ ] Quick Send anonymous and end-to-end encrypted, no link to team data
- [ ] Revoke and end date remove sessions and push subscriptions
- [ ] `audit_log` records member added, code regenerated, member revoked
- [ ] Search and upload rate-limited per person

## 13. Repo and environments

```
tishu/
├─ apps/
│  ├─ worker/          Hono API, cron, push; src/routes, src/auth, src/db, migrations/
│  ├─ web/             React + Vite app, service worker
│  └─ mobile/          (later) Expo app
├─ packages/
│  ├─ shared/          Zod schemas, API client and types, query hooks, IST dates
│  └─ tokens/          colours, spacing, type for web and phone
├─ tests/              Playwright end to end
├─ docs/               this plan, the build guide, progress, designs
└─ .github/workflows/
```

| Environment | Address | Data | Deploys |
| --- | --- | --- | --- |
| Local | `wrangler dev` | Local D1, R2, KV | On save |
| Staging | staging subdomain or workers.dev | Own D1, R2, KV | Every push to `main` |
| Production | the real domain | Real data | On a `v*` tag |

Pipeline: install → typecheck → lint → test → build → apply D1 migrations → `wrangler deploy`;
then a Playwright smoke test on staging. Workers Logs on. Cron run time stored; admin dashboard warns
if older than 15 minutes. Weekly `wrangler d1 export` to a private R2 bucket.

## 14. Phone app (later, Weeks 7–9)

React Native + Expo (dev builds), Expo Router, NativeWind, TanStack Query with the same typed client,
expo-notifications + Expo Push Service, expo-secure-store for the token. API additions then:
Bearer tokens (already in v1), `POST /api/devices` for Expo tokens, `GET /api/app-version`.
**For now:** keep packages/shared and packages/tokens free of DOM APIs so the phone app can reuse them.

## 15. Decisions assumed until the owner says otherwise

- Platform: Cloudflare only.
- Domain: not bought yet; use workers.dev URLs. Connect the real domain before interns join, because
  sessions, installs and push permissions belong to one web address.
- Second device: pairing code from a signed-in device.
- Button colour: the blue `#2B66C2` from the designs.
- Reminder defaults: 3 hours before; quiet hours 10 PM–7 AM IST.
