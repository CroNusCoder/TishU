# Security gate A: before interns get codes

Written for: the owner, and whoever runs Gate C. Covers every item in tech-plan §12 that touches sign-in, sessions or access.

Test files are in `apps/worker/test/` unless they start with `tests/`, which are Playwright.

## Checklist

| §12 item | Code | Tests | Status |
| --- | --- | --- | --- |
| Member codes random | `auth/member-codes.ts`, `randomCode` in `packages/shared/src/codes.ts` (WebCrypto, no modulo bias) | `members.test.ts` "are 8 characters from the 31-letter alphabet"; `packages/shared/test/shared.test.ts`; `apps/web/src/lib/quicksend.test.ts` "skip bytes that would bias the result" | Covered |
| Member codes single use | `consumeMemberCode`: one atomic `UPDATE ... RETURNING` | `members.test.ts` "are single use", "can't be used twice at the same moment"; `join.test.ts` "marks the code used", "lets only one of several simultaneous joins through" | Covered |
| Member codes expire in 48 h | `createMemberCode`, default in `packages/shared/src/members.ts` | `members.test.ts` "expire in 48 hours by default", "work before they expire and not after"; `join.test.ts` "an expired code" | Covered |
| Only the code's hash stored | `hashMemberCode`: HMAC-SHA-256 with `CODE_PEPPER` | `members.test.ts` "are stored only as an HMAC", "never appear in the member list"; `bootstrap.test.ts` "stores only the hash" | Covered |
| Joins throttled | `auth/throttle.ts`, `routes/auth.ts`: 5 per IP per 15 min, 20 per team per hour | `join.test.ts` "join throttle"; `gate-a.test.ts` "20 wrong joins at once from one IP" | Covered, **fixed at this gate** |
| Session tokens 256-bit random | `randomToken` in `auth/sessions.ts` | `join.test.ts` "is a 256-bit token" | Covered |
| Session tokens hashed in DB | `newSession`: SHA-256 | `join.test.ts` "only its SHA-256 is stored"; `sessions.test.ts` "refuses the stored hash used as a token" | Covered |
| Sent only as HttpOnly, Secure, SameSite=Lax cookie (or Bearer) | `setSessionCookie`, `readToken` | `join.test.ts` "sends the token only as..."; `devices.test.ts` "start a separate session"; `sessions.test.ts` "accepts Authorization: Bearer", "doesn't put a Bearer token into a cookie"; `tests/join.spec.ts` checks the real cookie and that page scripts can't read it | Covered |
| Writes check `Origin` | `auth/guards.ts` | `guards.test.ts` "Origin check on writes" (including lookalike origins, `null`, no Origin with a cookie, DELETE); `tests/join.spec.ts` on the built app | Covered |
| Writes require JSON | `auth/guards.ts` | `guards.test.ts` "JSON requirement on writes" | Covered |
| Every query limited to the team | Team filter in every route; `requireAuth` joins session, member and team | `access.test.ts` "a member of team A gets 404 on team B's task and project"; `members.test.ts` "other teams"; `projects.test.ts` "no team sees another team's projects", "an admin can't touch another team's project"; `who-can.test.ts` "can't touch another team's prompt"; `gate-a.test.ts` "a session row pointing at a different team" | Covered |
| Every query limited to allowed projects | `auth/access.ts`, `findVisibleTask`, tree query in `routes/projects.ts` | `access.test.ts` "within a team"; `projects.test.ts` "access filtering"; `who-can.test.ts` "See projects" | Covered |
| All input validated with Zod | `parseJson` and schemas in `packages/shared`; ids through `idSchema` | `shared.test.ts`; "rejects" cases in `members`, `join`, `devices`, `projects` and `quicksend` tests; `access.test.ts` "strange ids are a plain 404"; `gate-a.test.ts` "huge bodies" | Covered, **fixed at this gate** |
| Comments render as plain text, no raw HTML | React escapes text, and nothing uses raw HTML | Comment screens arrive in Step 11 | **Not built yet** (Step 11) |
| Strict Content Security Policy, no third-party scripts | `apps/web/public/_headers`; fonts self-hosted; `assetsInlineLimit: 0` | `tests/quicksend.spec.ts` "sends the strict headers and works under its CSP"; `tests/join.spec.ts` "joining works under the CSP" | Covered |
| `CODE_PEPPER` only in Worker secrets | `.dev.vars` (gitignored, generated), `wrangler secret put` (see `docs/deploy-setup.md`) | `gate-a.test.ts` "secrets stay out of the repo", "with no pepper set... it fails closed"; manual: repo scan below | Covered |
| VAPID private key only in Worker secrets | Not built | `gate-a.test.ts` checks `wrangler.jsonc`; the rest arrives in Step 16 | **Not built yet** (Step 16) |
| Quick Send anonymous, end-to-end encrypted, no link to team data | `routes/quicksend.ts`, `apps/web/src/lib/quicksend.ts` | `quicksend.test.ts` "separation from team data"; `apps/web/src/lib/quicksend.test.ts`; `tests/quicksend.spec.ts` "sends in one browser..." (no cookies, no plain text in the upload) | Covered |
| Revoke removes sessions and push subscriptions | `routes/members.ts` | `members.test.ts` "removes sessions, push subscriptions and unused codes"; `devices.test.ts` "signs out every device at once"; `tests/join.spec.ts` "a revoked person is sent to /join" | Covered, **fixed at this gate** |
| End date removes sessions and push subscriptions | `endInternships` in `cron.ts`, checks in `requireAuth`, join and pair | `devices.test.ts` "endInternships" (4 tests); `sessions.test.ts` "refuses a member past their end date, before the daily cron runs"; `join.test.ts` "past their end date" | Covered, **fixed at this gate**. Runs daily from Step 17 |
| `audit_log` records member added, code regenerated, member revoked | `routes/members.ts`, inside the same batch as the change | `members.test.ts` "audit log" | Covered |

Two §12 items don't touch this gate and weren't built at the time: files staying private (Step 22), and rate limits on search and
upload (Steps 22 and 23). Gate C must check them, along with the two rows marked "Not built yet".

### Built since, for Gate C to review

| §12 item | Code | Tests |
| --- | --- | --- |
| Comments render as plain text | `CommentBody` in `components/TaskDetail.tsx`, `parseMentions` in `packages/shared` | `tests/tasks.spec.ts`, `tests/search.spec.ts`: markup in a comment stays text |
| VAPID private key only in Worker secrets | `.dev.vars` locally; `wrangler secret put` | `gate-a.test.ts` "wrangler.jsonc holds no pepper or private VAPID key"; `push.test.ts` "only the public key is ever returned" |
| Files private, downloads only through the API | `routes/files.ts` | `files.test.ts` "blocked across teams and projects" |
| Search and upload rate-limited per person | `searchRule` in `routes/search.ts`, `uploadRule` in `routes/files.ts` | `search.test.ts` "rate limit"; `files.test.ts` "is rate-limited per person" |
| Everything limited to allowed projects, for what's new | `routes/search.ts`, `routes/checkins.ts`, `routes/templates.ts` | `search.test.ts` "limited to what the member may see"; `checkins.test.ts` "only shows words from projects you can see"; `templates.test.ts` "what the list gives away" |
| The owner's one exception to that: every team member sees the whole project tree (names, status, counts, people) | `GET /tree` in `routes/projects.ts` | `projects.test.ts` "who sees what", including "gives away nothing from inside a task" and "seeing a project on the tree doesn't let anyone in" |

New since this review, and worth Gate C's attention: the Worker fetches push endpoints, so `isPushEndpoint` limits them to real push services (`push.test.ts`
"where the Worker will send"); uploads skip the JSON rule on one exact path and keep the Origin check (`files.test.ts` "the same checks as any write").

## "Who can" table (§6)

Every row has its own `describe` in `who-can.test.ts`, run against real routes.

## Gaps found by trying to break it, now fixed

Each started as a failing test in `gate-a.test.ts`: 16 tests failed before these fixes, and I ran them before changing anything.

| Attack | What happened | Fix |
| --- | --- | --- |
| Send many wrong codes at the same moment | All 20 of 20 simultaneous tries from one IP, and 80 of 80 across many IPs, got through, because the throttle checked first and counted after. This matters most for 6-digit pairing codes | Count each attempt first in one atomic statement, and give it back on success |
| A thief makes a pairing code, then you sign out everywhere | The code still worked, so the stolen device could get straight back in | "Sign out all", revoke and end date now delete pairing codes |
| Same, after an admin revokes and re-invites someone | The old code worked once they were active again | Same |
| Send `HEAD` to a delete-on-open clip | The clip was used up, because Hono runs the GET handler. The live Worker returned 405 | 405 again |
| Read API responses from a shared computer's cache | No `Cache-Control` or `nosniff` on API responses | `no-store` and `nosniff` on all of `/api` |
| Present a dead session cookie | The cookie was never cleared, because a thrown error's response dropped it | Return the response, keeping the cookie header |
| Send a 300 KB body to any route | It was fully read and parsed, spending the CPU budget | 256 KB limit on `/api`, answered with 413 |

Two smaller changes with no failing test beforehand: the log line for unexpected errors no longer includes Drizzle's query
parameters, and the site now sends `Strict-Transport-Security`.

## Tried, and it held

- Reaching member data through the public paths: `..%2f`, `%2e%2e`, double slashes, case changes and trailing slashes.
- A session row pointing at another team, and access rows pointing at another team's project.
- Using the stored hash as a token, an empty Bearer, or the old dev sign-in header.
- A changed role takes effect on the very next request.
- The Vite dev origin is refused in staging and production.
- A server error gives a generic message. With no pepper set, codes can't be made or used.

## Known limits, for you to judge

- **Quick Send has no rate limit**, the same as the live Worker. Someone could use up the 1,000 KV writes a day, which would stop
  Quick Send and nothing else.
- **The shared pairing limit can be used to annoy:** 50 failed guesses in 15 minutes blocks pairing for everyone until the window
  ends. Nobody gets in, and joining with member codes isn't affected.
- **Throttle windows are fixed**, so up to twice the limit is possible across a window boundary.
- **Not tested against real Cloudflare:** everything here ran on the local Workers runtime. Confirm on staging that `_headers` is
  served and that `CF-Connecting-IP` is what the throttle sees.
