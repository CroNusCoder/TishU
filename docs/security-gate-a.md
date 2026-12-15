# Security gate A: before anyone is invited

Written for: the owner, and whoever runs Gate C. This is the review the guide asks for at "Gate A · Before anyone is invited"
(docs/phases/phase-1-core.md), done after steps 1.05–1.09, with Google sign-in in place of member codes. For each item: the
code, the tests, and what I tried.

Test files are in `apps/worker/test/` unless they start with `tests/`, which are Playwright.

## The nine items

| Item | Code | Tests | Status |
| --- | --- | --- | --- |
| `state`, PKCE and `nonce` required and checked; the short-lived cookie cleared after use | `routes/google.ts` (callback deletes `tishu_google` before anything else), `auth/google.ts` (`pkceChallenge`, `verifyClaims`) | `auth-google.test.ts` "sends them to Google with state, nonce, PKCE...", "keeps the flow in a short-lived, locked-down cookie", "refuses a wrong state", "refuses a callback with no flow cookie", "refuses a wrong nonce", the first sign-in test checks the PKCE verifier sent to Google and that the cookie is cleared; `gate-a.test.ts` "a refused callback clears the flow cookie too", "a callback with two states / a huge code / a huge error / no code fails" | Covered, **tightened at this gate** |
| Redirect URI fixed per environment; `returnTo` can't send anyone off-site | `redirectUri` built from the request origin, which Google only accepts if it is on the registered list for that environment; `safeReturnTo` in `auth/google.ts` | `auth-google.test.ts` "comes back to a safe returnTo, and ignores an unsafe one", `describe("safeReturnTo")`; `gate-a.test.ts` "off a developer's machine, Google is sent back to the address the request came to, never a forwarded host" | Covered. The owner registers exactly one redirect URI per environment (deploy-setup.md) |
| ID token checks: issuer, audience, expiry, `email_verified` | `verifyClaims` in `auth/google.ts` | `auth-google.test.ts` "refuses a wrong audience / wrong issuer / an expired token / an unverified email", `describe("verifyClaims")` | Covered. The token comes straight from Google's token endpoint over TLS with our secret, so its signature isn't checked again |
| An uninvited, revoked or ended account never reaches a team | `signInWithGoogle` in `auth/signin.ts`; `requireAuth` re-checks status and end date on every request | `auth-google.test.ts` "an uninvited address gets no session", "a revoked member gets no session, and isn't re-activated", "an ended member gets no session, by status or by a passed end date", "a session stops working once its membership is unlinked"; `sessions.test.ts` "refuses a revoked member, even if a session row survived", "refuses a member past their end date, before the daily cron runs" | Covered |
| A linked member can't be taken over by another Google account with the same email | Users found by Google's `sub`, never by email; `linkMemberships` checks the owner inside the write and returns only what it linked | `auth-google.test.ts` "a member linked to another account is never re-linked", "two accounts with the same address signing in at once: exactly one gets the membership", "after Reset sign-in, the next account with the address links afresh" | Covered, **fixed at this gate** |
| No Google tokens stored; secrets only in `.dev.vars` and Wrangler secrets | Callback keeps only the verified identity; `GOOGLE_CLIENT_SECRET` read from env | `gate-a.test.ts` "no Google token is stored: users and sessions have no column for one", "wrangler.jsonc holds no Google client secret", "wrangler.jsonc holds no pepper or private VAPID key", ".dev.vars is gitignored" | Covered |
| Every `/api` route goes through auth, `can()`, Zod, the rate limiter and the team filter | Middleware order in `src/index.ts`; `requireAuth`, `can()` in `packages/shared`, `parseJson`/`parseQuery`, `auth/access.ts` | `routes.test.ts`: the full list of routes with who may use each, checked against the app's own route table, so a new route fails until someone decides; every session route returns 401 with no session and with a made-up token; the per-session and signed-out limits answer 429 on every route. `who-can.test.ts` runs each permission row against real routes; the team filter is in `access.test.ts`, `projects.test.ts` and `gate-a.test.ts` "a session row pointing at a different team" | Covered, **list added at this gate** |
| No dev-only or code-based sign-in route | Member codes, pairing codes and `CODE_PEPPER` removed in step 1.06; the local stand-in for Google answers 404 outside local | `routes.test.ts` (no such route exists); `sessions.test.ts` "the dev-only sign-in from step 1.05 is gone", "the old dev sign-in header no longer signs anyone in"; `auth-google.test.ts` "never uses the local stand-in for Google outside local development" | Covered |
| Session cookie flags; tokens stored only as hashes; sign-out and revoke really delete them | `setSessionCookie` and `newSession` in `auth/sessions.ts`; `routes/members.ts`; `routes/devices.ts` | `auth-google.test.ts` "sets a session cookie: HttpOnly, Secure, Lax, 90 days, and only its hash is stored"; `sessions.test.ts` "refuses the stored hash used as a token", `describe("POST /api/auth/signout")`; `members.test.ts` "revoke signs them out everywhere"; `devices.test.ts` "signs out every device at once", "signs out people past their end date"; `gate-a.test.ts` "logging out clears the cookie, keeping its attributes" | Covered |

## Gaps found at this gate, now fixed

| Attack | What happened | Fix |
| --- | --- | --- |
| Two Google accounts with the same address sign in at the same moment | Only one got the membership, because the owner check sits in the write. But the other still wrote a "joined" audit row and told the admins someone joined | `linkMemberships` returns the rows it actually linked, and only those get an audit row and a notice |
| Send a callback with odd parameters (two `state` values, a 5,000-character code) | Handled, but the parameters weren't validated with Zod like every other input | `callbackQuerySchema` in `routes/google.ts`, with length limits |
| A route added without anyone deciding who may use it | Nothing would have noticed | `routes.test.ts` fails until the route is listed with its rule |

## Tried, and it held

- A forwarded host header to send Google's answer to another address, in staging and production.
- A made-up Bearer token and no session on every one of the 61 signed-in routes.
- A session row pointing at another team; a role change takes effect on the next request.
- The old dev sign-in route and header.

## Left for later, and what to do until then

- **Guests can still read some team-wide lists** (names and roles on the Team screen, the prompt library, templates and check-ins)
  until step 5.10 defines guests fully. **Don't invite guests before step 5.10.**
- **Not tested against real Cloudflare:** everything here ran on the local Workers runtime. On staging, check that the rate-limit
  binding is accepted and that sign-in works from a phone (the "You check" step below).

## You check

Push to staging and sign in on your phone. Then tag `v0.1.0`, run `pnpm admin:bootstrap --env production ...` with your Google
address, sign in as owner, and add a second owner.

## Earlier review

The first version of this gate was written for member codes, which step 1.06 replaced with Google sign-in. Its findings are kept
here for Gate C.

### Built before this review, for Gate C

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

### Gaps found at the first review (member codes), now fixed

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

### Tried at the first review, and it held

- Reaching member data through the public paths: `..%2f`, `%2e%2e`, double slashes, case changes and trailing slashes.
- A session row pointing at another team, and access rows pointing at another team's project.
- Using the stored hash as a token, an empty Bearer, or the old dev sign-in header.
- A changed role takes effect on the very next request.
- The Vite dev origin is refused in staging and production.
- A server error gives a generic message. With no pepper set, codes can't be made or used.

### Limits noted at the first review

- **Quick Send has no rate limit**, the same as the live Worker. Someone could use up the 1,000 KV writes a day, which would stop
  Quick Send and nothing else.
- **The shared pairing limit can be used to annoy:** 50 failed guesses in 15 minutes blocks pairing for everyone until the window
  ends. Nobody gets in, and joining with member codes isn't affected.
- **Throttle windows are fixed**, so up to twice the limit is possible across a window boundary.
- **Not tested against real Cloudflare:** everything here ran on the local Workers runtime. Confirm on staging that `_headers` is
  served and that `CF-Connecting-IP` is what the throttle sees.

## Re-run for step 5.03

Microsoft and the email code were checked against the same nine items. The table and the tests are in
`docs/plans/5.03.md` under "Gate A, re-run for the new flows".
