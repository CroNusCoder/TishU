# Security gate C: ready for outside teams

Written for: the owner. This is the review the guide asks for at "Gate C · Ready for outside teams"
(docs/phases/phase-2-stickiness.md). It covers every step in Phases 1 and 2, every security item, and Gate A's checks run
again against what Phases 2.01 to 2.14 added. No code was changed. The fixes are listed at the end for you to order.

Test files are in `apps/worker/test/` unless they start with `tests/` (Playwright) or name another folder.

**What I ran, on branch `feat/2.14-runbook` (a9cb4a1):** the whole Worker suite (40 files, 1,248 tests), `packages/shared`
(554 tests), `packages/tokens` (13) and `apps/web` (129). All passed. I did not run Playwright (`pnpm e2e`); see
"Couldn't check here".

**In short:** nothing I found lets one team read another team's data, lets a signed-out person reach private data, or
puts a session near an uploaded file. The public pages give away only what step 2.11 allows. There is one medium
gap (permission rules for guests written inline instead of in `can()`), Quick Send still lives on the app's origin
(fixed decision 6, step 7.01), and six small ones.

## 1. Every step in Phases 1 and 2

"Built" means I found the code and its tests, not only the `[x]` in progress.md. `[~]` steps are built and wait for
your check.

| Step | Status | Where it lives | Tests |
| --- | --- | --- | --- |
| 1.01 Scaffold the monorepo | Built | `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `.github/workflows/checks.yml` | `health.test.ts`; `tests/health.spec.ts` |
| 1.02 Database, schema and seed | Built | `apps/worker/src/db/schema.ts`, `db/seed.ts`, `apps/worker/migrations/` (0000 to 0022) | `schema.test.ts`, `seeded-rows.test.ts` |
| 1.03 Design tokens and app shell | Built, `[~]` | `packages/tokens/src/index.ts`, `tokens.css`, `components/AppShell.tsx` | `packages/tokens/test/tokens.test.ts`, `apps/web/src/lib/tokens-usage.test.ts`; `tests/shell.spec.ts` |
| 1.03a Near-black primary buttons | Built, `[~]` | `packages/tokens/src/index.ts` | `tokens.test.ts` "is near-black in light mode...", "matches WCAG's reference values" |
| 1.04 Deploys, domain and logs | Built, `[~]` | `.github/workflows/deploy.yml`, `apps/worker/scripts/check-deploy-config.mjs`, `src/lib/log.ts`, `wrangler.jsonc` | `logging.test.ts`; `tests/smoke/staging.spec.ts` |
| 1.05 Members, roles and invites | Built, `[~]` | `routes/members.ts`, `packages/shared/src/members.ts`, `components/Members.tsx` | `members.test.ts`; `tests/members.spec.ts` |
| 1.06 Google sign-in and first owner | Built | `routes/google.ts`, `auth/google.ts`, `auth/signin.ts`, `auth/sessions.ts`, `db/bootstrap.ts` | `auth-google.test.ts`, `sessions.test.ts`, `bootstrap.test.ts`; `tests/signin.spec.ts` |
| 1.07 Devices, revoke, permission table | Built | `routes/devices.ts`, `packages/shared/src/permissions.ts`, `auth/permissions.ts` | `devices.test.ts`, `who-can.test.ts`, `packages/shared/test/permissions.test.ts`; `tests/team.spec.ts` |
| 1.08 Rate limits and request guards | Built | `lib/rate-limit.ts`, `auth/guards.ts`, `auth/throttle.ts`, `page-headers.ts`, `apps/web/public/_headers` | `rate-limit.test.ts`, `guards.test.ts`; `tests/headers.spec.ts` |
| 1.09 Project tree | Built | `routes/projects.ts`, `lib/tree.ts`, `components/Projects.tsx` | `projects.test.ts`, `access.test.ts`; `tests/projects.spec.ts` |
| Gate A | Done | `docs/security-gate-a.md` | `gate-a.test.ts`, `routes.test.ts` |
| 1.10 Tasks API | Built | `routes/tasks.ts`, `lib/task-numbers.ts`, `lib/task-summaries.ts` | `tasks.test.ts`, `packages/shared/test/tasks.test.ts` |
| 1.11 Task screens | Built | `components/Tasks.tsx`, `TaskDetail.tsx`, `TaskForm.tsx`, `routes/_app/tasks.*` | `apps/web/src/lib/tasks.test.ts`; `tests/tasks.spec.ts` |
| 1.12 Guides | Built | `routes/guides.ts`, `lib/guides.ts`, `components/Guides.tsx`, `GuideDetail.tsx`, `apps/web/src/lib/markdown.ts` | `guides.test.ts`, `apps/web/src/lib/markdown.test.ts`, `apps/web/src/lib/guides.test.ts`; `tests/guides.spec.ts` |
| 1.13 Submit and review | Built | `lib/review.ts`, `routes/tasks.ts` (submit, review), `components/ReviewPanel.tsx` | `review.test.ts`, `packages/shared/test/review.test.ts`; `tests/review.spec.ts` |
| 1.14 Daily check-ins | Built | `routes/checkins.ts`, `lib/checkins.ts`, `components/CheckIn.tsx` | `checkins.test.ts`; `tests/checkins.spec.ts` |
| 1.15 The map as home | Built | `lib/tree.ts`, `packages/shared/src/branch-health.ts`, `components/ProjectMap.tsx`, `MapCanvas.tsx` | `map-health.test.ts`, `packages/shared/test/branch-health.test.ts`; `tests/map.spec.ts` |
| 1.16 Cheap live updates | Built | `routes/changes.ts`, `apps/web/src/lib/changes.ts` | `changes.test.ts`, `apps/web/src/lib/changes.test.ts`; `tests/changes.spec.ts` |
| 1.17 Notification inbox | Built | `routes/notifications.ts`, `notify.ts`, `components/Notifications.tsx` | `notifications.test.ts`; `tests/notifications.spec.ts` |
| 1.18 Landing page and waitlist | Built | `components/Landing.tsx`, `routes/waitlist.ts`, `scripts/waitlist-export.ts` | `waitlist.test.ts`, `packages/shared/src/waitlist.test.ts`; `tests/landing.spec.ts` |
| Gate B · team uses it daily | **Open** | (your team's feedback) | none yet |
| 2.01 Installable | Built | `apps/web/vite.config.ts`, `apps/web/src/sw.ts`, `InstallCard.tsx`, `UpdateBanner.tsx` | `apps/web/src/lib/update.test.ts`, `platform.test.ts`; `tests/pwa.spec.ts` |
| 2.02 Web push | Built | `push.ts`, `push-batches.ts`, `routes/devices.ts`, `PushCard.tsx` | `push.test.ts`; `tests/push.spec.ts` |
| 2.03 Reminders, summary, nudges | Built | `reminders.ts`, `cron.ts`, `scripts/run-cron.mjs` | `cron.test.ts`; `tests/reminders.spec.ts` |
| 2.04 Prompts | Built | `routes/prompts.ts`, `packages/shared/src/prompts.ts`, `Prompts.tsx`, `PromptFill.tsx` | `prompts.test.ts`, `packages/shared/src/prompts.test.ts`, `packages/shared/test/prompts.test.ts`; `tests/prompts.spec.ts` |
| 2.05 Prompt results | Built | `prompt-results.ts`, `PromptDetail.tsx` | `prompts.test.ts` (results), `apps/web/src/lib/prompt-results.test.ts` |
| 2.06 Attachments | Built | `routes/files.ts`, `files-host.ts`, `files-link.ts`, `lib/disposition.ts`, `FileLink.tsx` | `files.test.ts`, `packages/shared/src/files.test.ts`, `apps/web/src/lib/files.test.ts`; `tests/files.spec.ts` |
| 2.07 Search | Built | `search.ts`, `routes/search.ts`, `db/search-backfill.ts`, `Search.tsx` | `search.test.ts`, `packages/shared/test/search.test.ts`; `tests/search.spec.ts` |
| 2.08 Calendar and availability | Built | `routes/availability.ts`, `Calendar.tsx`, `AwayDays.tsx` | `availability.test.ts`, `packages/shared/src/availability.test.ts`, `apps/web/src/lib/calendar.test.ts`; `tests/calendar.spec.ts` |
| 2.09 Templates and playbooks | Built | `templates.ts`, `routes/templates.ts`, `auth/signin.ts` (playbook on first sign-in) | `templates.test.ts`, `playbooks.test.ts`; `tests/templates.spec.ts` |
| 2.10 Skill map | Built | `routes/skills.ts`, `lib/skills.ts`, `Skills.tsx` | `skills.test.ts`, `packages/shared/test/skills.test.ts`; `tests/skills.spec.ts` |
| 2.11 Certificates and portfolios | Built | `routes/certificates.ts`, `index.ts` (`keepOutOfSearch`), `Certificates.tsx`, `routes/verify.$publicId.tsx`, `routes/p.$handle.tsx` | `certificates.test.ts`, `packages/shared/test/certificates.test.ts`, `apps/web/src/lib/certificates.test.ts`; `tests/certificates.spec.ts` |
| 2.12 Handover on exit | Built | `routes/handover.ts`, `lib/handover.ts`, `routes/members.ts` (wizard), `Handover.tsx` | `handover.test.ts`, `packages/shared/test/handover.test.ts`; `tests/handover.spec.ts` |
| 2.13 Polish and accessibility | Built | `ErrorScreens.tsx`, `Skeleton.tsx`, `ErrorNote.tsx` | `apps/web/src/lib/errors.test.ts`; `tests/a11y.spec.ts` |
| 2.14 Load test, backups, runbook | Built | `scripts/load-test.ts`, `scripts/backup.ts`, `scripts/restore-backup.ts`, `.github/workflows/backup.yml`, `lib/read-only.ts`, `docs/runbook.md`, `docs/load-report.md` | `backup.test.ts`, `read-only.test.ts`, `rows-per-endpoint.test.ts` |

Nothing is missing. Two things are still open outside code: Gate B, and your checks on 1.03 to 1.05 and Gate A's phone
sign-in on staging.

## 2. Every security item

### Tech plan §12

The tech plan predates Google sign-in. Items about codes are marked "replaced".

| Item | Status | Where | Tests |
| --- | --- | --- | --- |
| Member codes random, single-use, 48 h, hashed, joins throttled | **Replaced** by Google sign-in (1.06); codes, pairing codes and `CODE_PEPPER` removed (migrations 0007, 0008). The callback keeps a D1 throttle | `routes/google.ts`, `auth/signin.ts`, `auth/throttle.ts` | `sessions.test.ts` "the dev-only sign-in from step 1.05 is gone"; `auth-google.test.ts`; `gate-a.test.ts` |
| Session tokens 256-bit, hashed, HttpOnly/Secure/Lax cookie or Bearer | Holds | `auth/sessions.ts` (32 random bytes, `setSessionCookie`) | `auth-google.test.ts` "sets a session cookie..."; `sessions.test.ts` "refuses the stored hash used as a token" |
| Writes check `Origin` and require JSON | Holds. Uploads skip JSON on one exact path and keep the Origin check | `auth/guards.ts` | `guards.test.ts`; `files.test.ts` "the same checks as any write"; `waitlist.test.ts` "refuses a form posted from another site" |
| Every query limited to team and allowed projects (tree excepted) | Holds | `auth/access.ts`, each route's `teamId` filter | `access.test.ts`, `projects.test.ts`, `gate-a.test.ts`; Phase 2: `files.test.ts` "blocked across teams and projects", `search.test.ts`, `certificates.test.ts` "nobody in another team can issue", `push.test.ts` "never sends to another team's subscription" |
| Files private; downloads only through the API after an access check | Holds | `routes/files.ts` (`findVisibleAttachment`), `files-link.ts`, `files-host.ts` | `files.test.ts` "blocked across teams and projects", "signed links" |
| Zod on all input; comments plain text plus @mentions | Holds (see the Zod rule below) | `lib/http.ts`, `apps/web/src/lib/markdown.ts` | `markdown.test.ts`; `tests/tasks.spec.ts`, `tests/search.spec.ts` |
| Strict CSP, no third-party scripts or trackers | Holds. Fonts are self-hosted; the QR code is drawn locally | `page-headers.ts`, `apps/web/public/_headers`, API CSP in `index.ts` | `rate-limit.test.ts` "the Worker adds the same page headers as _headers"; `tests/headers.spec.ts` |
| VAPID private key and `CODE_PEPPER` only in secrets | Holds; `CODE_PEPPER` **replaced** (removed in 1.07) | `.dev.vars`, `wrangler secret put` | `gate-a.test.ts` "wrangler.jsonc holds no pepper or private VAPID key"; `push.test.ts` "only the public key is ever returned" |
| Quick Send anonymous, end-to-end encrypted, no link to team data | **Partial.** Anonymous, ciphertext only, touches only `CLIPS`. But it still runs inside the app Worker on the app's origin. Fixed decision 6 moves it out in step 7.01 | `routes/quicksend.ts`, mounted at `index.ts:118` | `quicksend.test.ts`; `tests/quicksend.spec.ts` |
| Revoke and end date remove sessions and push subscriptions | Holds, on all three paths: revoke, handover wizard, daily cron | `routes/members.ts` (`signOutEverywhere`), `cron.ts:91-94`; `requireAuth` re-checks status | `push.test.ts` "revoking someone removes every subscription"; `devices.test.ts` "signs out people past their end date"; `members.test.ts` "revoke signs them out everywhere"; `sessions.test.ts` "refuses a revoked member, even if a session row survived". The wizard's own sign-out has no test (G8) |
| `audit_log`: member added, code regenerated, member revoked | Holds. "Code regenerated" is **replaced** by `member.sign_in_reset` (Reset sign-in) | `routes/members.ts` | `members.test.ts` (audit rows at lines 408-427) |
| Search and upload rate-limited per person | Holds | `searchRule` in `routes/search.ts`, `uploadRule` in `routes/files.ts` | `search.test.ts` "rate limit"; `files.test.ts` "is rate-limited per person" |

### Gate A's nine items, checked again

| Item | Status now | Notes |
| --- | --- | --- |
| state, PKCE, nonce; flow cookie cleared | Holds | No change since Gate A |
| Fixed redirect URI; safe `returnTo` | Holds | No change |
| ID token: issuer, audience, expiry, `email_verified` | Holds | No change |
| Uninvited, revoked or ended never reach a team | Holds | 2.09's playbook runs only for memberships `signInWithGoogle` already accepted; 2.12's wizard deletes sessions in the same batch as the status change |
| No takeover by another account with the same email | Holds | No change |
| No Google tokens stored; secrets only in `.dev.vars` and secrets | Holds | New secret `FILES_SIGNING_KEY` is read from env, refused under 32 characters, and absent from `wrangler.jsonc` |
| Every `/api` route through auth, `can()`, Zod, rate limit, team filter | Holds, with gap G1 | `routes.test.ts` now lists 108 rows (13 public). It passes, so no registered route is missing from it. Some guest rules are inline (G1) |
| No dev-only or code-based sign-in | Holds | The local stand-in for Google still answers 404 off local |
| Cookie flags, hashed tokens, sign-out and revoke delete | Holds | No change |

### CLAUDE.md rules

| Rule | Status | Where | Tests |
| --- | --- | --- | --- |
| Team isolation; other teams' data is 404 | Holds | Every Phase 2 route filters by `auth.team.id`; loaders return 404 (`findVisibleTask`, `findVisibleAttachment`, `loadCertificate`, `findPerson`, `findPrompt`) | See the §12 row above |
| Every permission through `can()` | **Partial (G1)** | `auth/permissions.ts`; inline guest checks listed in G1 | `packages/shared/test/permissions.test.ts`, `who-can.test.ts` |
| Zod on every body and query | Holds | `parseJson`/`parseQuery` everywhere. Three deliberate exceptions, each checked by hand: Quick Send reads text and runs Zod on each field; the files host checks `e` and `s` with a regex and HMAC; the local fake Google reads raw query values (local only) | `routes.test.ts`, each route's 400 tests |
| No logging of tokens, emails, user text | **Partial (G3)** | All logs go through `lib/log.ts`, which masks emails and long tokens and cuts at 120 characters | `logging.test.ts` "no code logs with console directly", "mask emails, drop tokens and cut long text" |
| Markdown only through the shared sanitiser | Holds | One renderer, `apps/web/src/lib/markdown.ts` + `components/Markdown.tsx`. It builds React elements, never HTML; links only http, https, mailto or in-app paths; external links get `noopener noreferrer nofollow ugc`. It lives in `apps/web`, not `packages/shared`, so the phone app will need it moved | `apps/web/src/lib/markdown.test.ts` |
| No `dangerouslySetInnerHTML` | Holds | None anywhere in `apps` or `packages` (no `innerHTML` either) | grep |
| Files only from the files hostname | Holds | `index.ts` sends the files host to `filesHost`; `/f/` on the app host is 404; R2 is read in one place, `files-host.ts:58` | `files.test.ts` "the app's hostname never serves file bytes", "the files hostname serves nothing else" |
| Unauthenticated endpoints rate limited, no KV counting | **Partial (G2)** | `limitPublic` (binding) on every `/api` public path; D1 counters for waitlist and the Google callback; `limitByIp` on the files host. The `/p/<handle>` page lookup has none | `routes.test.ts` "the signed-out rate limit covers every public route"; `certificates.test.ts` "is rate limited" |
| Public links carry 128 bits of randomness | Holds | Certificate `public_id`: 16 random bytes (`newPublicId`, `certificates.ts:35`), checked as 22 base64url characters. File links: HMAC-SHA256, 5 minutes. Quick Send: 256-bit id. Portfolio handles are chosen by the person and are public on purpose | `certificates.test.ts` "answers 404 for a guessed, altered or internal id"; `files.test.ts` "signed links" |
| Secrets not committed | Holds | `.dev.vars` is gitignored; no secret values in `wrangler.jsonc` or workflows (they use `secrets.*`) | `gate-a.test.ts` |
| No `any` | Holds | Only in the generated `apps/web/src/routeTree.gen.ts` | grep |

## 3. Gate A's checks on what Phase 2 added

### The public pages

I read each handler: `routes/waitlist.ts`, `publicPages` and `findPortfolio` in `routes/certificates.ts`, and
`keepOutOfSearch` in `index.ts`.

| Check | Waitlist `POST /api/waitlist` | Verify `GET /api/public/verify/:publicId` | Portfolio `GET /api/public/portfolio/:handle` |
| --- | --- | --- | --- |
| Rate limit | `limitByIp`, `limitPublic`, then D1: 5 an hour per address and 200 an hour in all, counted before the body is read | `limitByIp`, `limitPublic` (30 a minute on staging and production) | Same as verify. The page `/p/<handle>` also does a D1 lookup with no limit (G2) |
| What it gives away | `{ ok: true }` for new, repeat and honeypot alike. Nothing about who is on the list | Team name, person's name, kind, role, dates, issue date, valid or revoked. No email, no internal id, no summary or facts | Name, team, `indexable`, and per live certificate: public id, kind, role, dates, issue date and the task titles the admin approved. No email, summary, skill counts or task ids |
| Revoked, hidden, off | n/a | Revoked says "revoked". Hidden still verifies (as designed) | Off, revoked member, guest or invited member: 404. Revoked and hidden certificates are left out |
| Enumeration | Same answer every time | Ids are 128 random bits; a bad shape is 404 before the database | Handles are human words and can be guessed at 30 a minute per address. Off and missing give the same 404. A signed-in member can learn a handle is taken through `PUT /api/portfolio`'s 409 (see "Limits") |
| Search engines | n/a | `X-Robots-Tag: noindex` always, plus a `robots` meta tag | `noindex` unless the owner allows it, and on any error |
| Cache | `no-store` (all of `/api`) | `no-store` | `no-store` |
| CSP | API CSP `default-src 'none'` | Same; the page gets the strict page CSP | Same |
| Origin and body | Origin checked, JSON only, 256 KB limit, strict Zod object | GET only | GET only |

### File downloads

I read `routes/files.ts`, `files-host.ts`, `files-link.ts` and `lib/disposition.ts`.

| Check | Result |
| --- | --- |
| Access before a link | `GET /api/files/:id` checks team, archived task and allowed projects, then signs a link. Same 404 for missing and not yours |
| Link | `/f/<id>?e=<expiry>&s=<HMAC>`, 5 minutes. Expiry further ahead than 5 minutes is refused even if signed. Signature compared by WebCrypto. Key must be 32+ characters |
| Cross-team | The files host looks the file up by id alone, but only a link the API signed after the access check gets that far |
| Headers | `nosniff`, `CSP: sandbox; default-src 'none'`, `no-referrer`, `private, no-store`, `X-Frame-Options: DENY`, COOP. No `Cross-Origin-Resource-Policy` (G5) |
| Disposition | `attachment` for everything but PNG, JPEG, GIF and WebP. Filename escaped for both forms (RFC 6266) |
| Types | Checked by first bytes as well as the declared type; anything starting with `<` is refused as text; SVG and HTML refused |
| Cookies | The session cookie has no `Domain`, so it never reaches `files.<domain>`. The files host sets and reads none |
| After access is lost | A link already handed out works until it expires, up to 5 minutes (see "Limits") |
| Rate limit | `limitByIp`. A bad signature is refused before the database |

### Repo-wide checks

- `dangerouslySetInnerHTML` / `innerHTML`: none.
- `any`: none outside the generated route tree.
- `console.*`: only in `lib/log.ts`. Every log call passes short fixed messages or `describeError`, except G3.
- Routes missing from `routes.test.ts`: none. The test compares its list with `app.routes`, and it passes. It doesn't
  cover the files host's one route or the page paths in `route()` (G6).
- Inline role checks: see G1.
- FTS: `searchTokens` keeps only letters and numbers, so nothing typed acts as FTS5 syntax.
- Service worker: precaches the shell only and never routes `/api`.

## Gaps found

| # | Severity | Where | What | Why it matters | Smallest fix |
| --- | --- | --- | --- | --- | --- |
| G1 | Medium | `routes/search.ts:99`, `:243`; `routes/handover.ts:66`; `routes/tasks.ts:598`; `lib/review.ts:48`; `lib/guides.ts:22`, `:38`; `lib/tree.ts:125` | Guest rules are written as `role === "guest"` instead of going through `can()`. They also disagree: search hides prompts from guests, but `GET /api/prompts` lists them | Breaks the CLAUDE.md rule. Nothing leaks today, but step 5.10 will change what guests see, and a missed copy is how a leak starts | Add rows to the `can()` table (for example `read_team_wide` for team guides and prompts, and use `comment` or a `submit_work` row for hand-ins) and call them here. Leave recipient lists alone (see note) |
| G2 | Low | `apps/worker/src/index.ts:176-194` (`keepOutOfSearch` calls `findPortfolio`) | Every page request to `/p/<anything valid>` runs a D1 query, and page requests skip the `/api` rate limiter | Fixed decision 9: every unauthenticated endpoint is rate limited. Costs only reads today | In `route()`, call `env.PUBLIC_LIMIT` for `/p/` paths first; when it says no, send `noindex` without the query |
| G3 | Low | `apps/worker/src/auth/signin.ts:86-89` | A failed playbook logs `error.message` as is | Drizzle puts query parameters in its message (Gate A's finding), here template task titles and descriptions. The 120-character cut usually stops before them, but not always | Log `describeError(error)` like every other call |
| G4 | Medium | `apps/worker/src/routes/quicksend.ts`, mounted at `index.ts:118` | Quick Send is still part of the app Worker, on the app's origin, beside the session cookie | Fixed decision 6 says it never shares an origin with the app. Outside teams will use the app on that origin | Step 7.01. Until then it stays anonymous and ciphertext-only |
| G5 | Low | `apps/worker/src/files-host.ts:19-26` | No `Cross-Origin-Resource-Policy` on file responses | For the 5 minutes a link works, another site could embed an inline image from it. Opening it in a tab isn't affected by this header | Add `"cross-origin-resource-policy": "same-origin"` to `LOCKED_DOWN` |
| G6 | Low | `apps/worker/test/routes.test.ts:213-216` | The reviewed list covers `app` only, not `filesHost` or the page paths in `route()` | A new unauthenticated path outside `/api` would pass unnoticed. `files.test.ts` covers today's files host | Add a second list built from `filesHost.routes`, and a test that names the page paths `route()` treats specially |
| G7 | Low | `apps/web/package.json:24` | `"qrcode": "^1.5.4"` is a range, though `saveExact` is on and 1.01 pinned the rest | The lockfile still holds 1.5.4, so CI installs don't drift; a fresh `pnpm add` might | Pin `"1.5.4"` |
| G8 | Low | `apps/worker/src/routes/members.ts:572` | The handover wizard deletes sessions and push subscriptions, but no test checks it | `requireAuth` refuses a revoked or ended member anyway, so the risk today is small. Without a test, a later change could drop the line unnoticed | In `handover.test.ts`, after each wizard path, check the person has no `sessions` or `push_subscriptions` rows |

Note on G1: some queries pick people by role, such as who gets an admin notice (`notify.ts:151`, `templates.ts:403`) or
who can take a branch (`lib/handover.ts:151`). These choose recipients, not permissions. They are fine as they are, but
5.10 should look at them too.

Not security, found on the way: the certificate and the verify page show the issue date in UTC, not the team's
timezone (`apps/web/src/components/Certificates.tsx:819` and `:969`). Something issued before 05:30 in India shows the
day before. Fix: send the issue day from the server with `zonedDay(issuedAt, team.timezone)`.

### Fixed on `fix/gate-c`

| Gap | What changed | Test |
| --- | ------------ | ---- |
| G1 | New `can()` rows `see_team_library`, `see_branches_above` and `submit_work` (everyone but guests). Search, guides, the tree, hand-ins and the wrap-up now call them. `GET /api/prompts` gives a guest an empty list, and every other prompt route answers 404, so search and the library agree | `permissions.test.ts`, `gate-c.test.ts`, `search.test.ts` |
| G2 | `route()` asks `PUBLIC_LIMIT` before looking up a `/p/` portfolio. Past the limit the page still loads, marked `noindex`, with no database read | `gate-c.test.ts` |
| G3 | A failed playbook logs `describeError(error)` | covered by `logging.test.ts` |
| G5 | File responses carry `Cross-Origin-Resource-Policy: same-origin` | `files.test.ts` |
| G6 | A second reviewed list for the files hostname, checked against `filesHost.routes`. The page paths `route()` treats specially (`/p/`, `/verify/`, `/f/`) are still covered by their own tests rather than a list | `routes.test.ts` |
| G7 | `qrcode` pinned to `1.5.4` | lockfile |
| G8 | Tests check that ending or revoking someone deletes their sessions and push subscriptions, and that their old tokens get 401 | `handover.test.ts` |
| Dates | The server sends `issuedDay` in the team's timezone; the certificate and the verify page show it | `certificates.test.ts` |

G4 stays open until step 7.01 moves Quick Send to its own Worker and domain.

### Limits worth knowing (by design, not gaps)

- **The waitlist's ceiling can be used to annoy.** About 40 addresses can use up the 200-an-hour ceiling and close the
  waitlist for an hour. Each attempt, refused or not, costs two D1 writes. Fine at today's size.
- **A handle's existence leaks to signed-in members.** `PUT /api/portfolio` answers 409 for a taken handle, even if
  that portfolio is off. It reveals the word, not the person.
- **File links outlive access by up to 5 minutes**, as step 2.06 chose.
- **Hidden certificates still verify**, as step 2.11 chose. Revoke is the way to make one say "revoked".

## Couldn't check here

- **Playwright and axe** (`pnpm e2e`, `tests/a11y.spec.ts`, `tests/headers.spec.ts`): no browser in this session. CI runs
  them on every PR.
- **Real Cloudflare:** that the rate-limit bindings are accepted on your plan, that `CF-Connecting-IP` is what they see,
  that `files.<domain>` and `files-staging.<domain>` point at the Worker with `FILES_ORIGIN` and `FILES_SIGNING_KEY`
  set, and that Cloudflare doesn't cache file responses.
- **The backup bucket:** that `tishu-backups` is private and its 30-day lifecycle rule exists (dashboard only). Each
  export holds every email, including the waitlist.
- **GitHub settings:** whether `CLOUDFLARE_API_TOKEN` is a repository secret or limited to an environment, and what
  the token may do.
- **Gate A's phone check** on staging, and your checks on 1.03 to 1.05.

## Founder decides

The guide says outside teams come after Gate B. Gate B is still open, so the first choice is whether to wait for it.

My recommended order for the fixes, smallest risk first:

1. **G1, guest rules into `can()`.** The only medium gap in our own code, and the one that matters most once someone
   invites a guest. Until it's fixed, keep Gate A's rule: don't invite guests before step 5.10.
2. **G4, Quick Send out of the app (step 7.01).** Decide whether outside teams wait for it. If not, I'd hide the Quick
   Send link from outside teams until it moves.
3. **G2, G3, G5 together.** Three small edits, one `/step` session: rate-limit the `/p/` lookup, fix the log line, add
   CORP to the files host.
4. **G6, G7 and G8.** Test and pinning tidy-ups.
5. **The UTC issue date** on certificates, whenever certificates are next touched.

Then: fix the gaps with `/step` sessions and tag `v1.0.0` (the step's "You check").
