# Phase 5 — Open to every team

**When this phase is finished:** a stranger can find TishU, create a team, invite people, hit sensible
limits on a free plan, pay for more, export or delete their data, and share work outward. The owner can see
and support every team from an operator console.

Several steps here depend on other companies and on the owner's decisions. Tell the owner about every
**Needs:** line at the kickoff session so they can start early.

Start with a kickoff session: re-read this file against what was built and propose edits.

---

### Step 5.01 · Self-serve teams and the team switcher
**Commit:** `feat: self-serve teams`
**Read first:** steps 1.05–1.07; fixed decisions 2, 5.
**You do first:** decide whether anyone may create a team or only people from the waitlist at first.
No design file: follow the no-design rule.
**Build:**
- A signed-in user with no team no longer sees "Not invited" alone: they may also create a team (name, slug,
  timezone, task prefix) and become its owner. If creation is waitlist-only, their email must be approved in
  the waitlist table first.
- A new team gets a small sample: one project, one guide, one task that walks the owner through the first
  ten minutes, and a setup checklist (invite a person, build your tree, write a guide, assign a task).
- Team switcher in the shell for users in more than one team. Switching changes `current_team_id` on the
  session; every query already filters by it.
- Leaving a team, and transferring ownership. A team always has an owner.
- Limits on team creation per user and per IP.
**Done when:**
- [ ] tests: creation, the waitlist gate, switching never leaks data between a user's teams, leaving,
      ownership transfer, creation limits
**You check:** create a second team with another Google account and switch between them.

### Step 5.02 · Email: invites and digests
**Commit:** `feat: email`
**Needs:** an email-sending service and DNS records on your domain.
**Read first:** steps 1.05, 2.03; the chosen service's current documentation.
**You do first:** choose the service, create the account, and add the SPF, DKIM and DMARC records it asks
for (Claude Code lists them). Run the `wrangler secret put` command for its key.
**Build:**
- `sendEmail()` in the Worker behind an interface, so the service can be swapped. Plain, short emails with
  a text version. Every non-essential email has a one-click unsubscribe.
- Invites: adding a member sends an invite email with the app link and which Google address to use. "Resend invite".
- Digests: the daily summary and the weekly review can be emailed; each member chooses per kind.
- Table `email_log` (to hash, kind, status, at) and handling of bounces and complaints from the service's
  webhook, with its signature verified: stop emailing addresses that bounce or complain.
- Per-team and global send limits.
**Done when:**
- [ ] tests with the service mocked: each email kind, unsubscribe, bounce handling, webhook signature check, limits
**You check:** invite yourself at another address; check the email does not land in spam.

### Step 5.03 · More ways to sign in
**Commit:** `feat(auth): email code and microsoft sign-in`
**Read first:** steps 1.06, 5.02; Gate A.
**You do first:** for Microsoft sign-in, register the app in Microsoft's portal (Claude Code gives the clicks).
**Build:**
- Email code: enter an email, receive a 6-digit code valid for 10 minutes, single use, stored as a hash, at
  most 5 attempts per code, with per-email and per-IP limits. Same "verified identity → user → session" function.
- Microsoft: the same redirect flow as Google, with its own verified-email checks.
- A user can have several sign-in methods. They are linked only when each has proved the same verified
  email; never by an unverified claim. A user sees and removes their methods in settings, and cannot remove the last.
- Team setting: which methods are allowed for this team.
**Done when:**
- [ ] tests for every rule above, including brute-force limits and that an unverified email never links accounts
- [ ] Gate A's checklist re-run for the new flows
**You check:** sign in to the same account by Google and by email code.

### Step 5.04 · Plans, limits and usage
**Commit:** `feat: plans and limits`
**Read first:** steps 2.06, 4.01.
**You do first:** decide the plans: what is free, what is paid, and the price. Claude Code proposes a table
from measured costs; you choose.
**Build:**
- Table `plans` in code (not editable by users) and `teams.plan`, `teams.plan_until`.
- Limits enforced in the API with clear messages: members, guests, storage, AI budget, outside share links,
  history length for map time travel. Reaching a limit never deletes or hides existing data.
- A Usage page for owners: each limit, current use, and what the next plan gives.
- The operator can grant a plan by hand (for early teams, clubs and students).
**Done when:**
- [ ] tests for each limit at, below and above the line, and for a plan that has expired
**You check:** put a test team on the free plan and hit the member limit.

### Step 5.05 · Billing
**Commit:** `feat: billing`
**Needs:** a payment provider account, which usually needs a registered business, a bank account and
identity checks. This can take days or weeks; start early. Get advice on tax and invoicing for your country.
**Read first:** step 5.04; the chosen provider's current documentation for hosted checkout, subscriptions and webhooks.
**You do first:** choose the provider and finish its onboarding. Create the products and prices there.
Run the `wrangler secret put` commands for its keys.
**Build:**
- Upgrade and manage-billing buttons that send the owner to the provider's hosted pages. Card details never
  touch TishU.
- A webhook endpoint that verifies the provider's signature, is safe to receive twice, and updates
  `teams.plan` and `plan_until`. Table `billing_events` keeps every event received.
- Failed payment: a grace period with a banner for owners, then a drop to the free plan's limits without
  deleting anything.
- Invoices and receipts come from the provider; link to them.
- Test mode in staging, live mode only in production.
**Done when:**
- [ ] tests with recorded webhooks: upgrade, renewal, failed payment, cancellation, a repeated event, a bad signature
**You check:** complete a test-mode purchase on staging and cancel it.

### Step 5.06 · Data controls and legal pages
**Commit:** `feat: export, deletion, legal pages`
**Needs:** privacy policy and terms text reviewed by someone qualified. Claude Code can draft an outline
marked DRAFT; it must not be published as final.
**Read first:** every table in the schema; step 2.06.
**You do first:** arrange the review of the legal text. Decide the support email address.
**Build:**
- Team export for owners: a zip with JSON for every table of that team and a folder of its files, built in
  the background in pieces and offered as a link that expires.
- Personal export: a member can download what they wrote and what is recorded about them.
- Delete team: owner only, typed confirmation, 30 days in which it can be undone, then every row and file
  is removed and the removal is recorded without the content.
- Remove a member's personal data on request while keeping the team's tasks: their name becomes "Former
  member" and their email, avatar, portfolio and sessions are removed.
- Pages: privacy, terms, and a plain "What we store" page generated from the real schema.
- Cookie use stays limited to the session and sign-in cookies, so no consent banner is needed; say so on the page.
**Done when:**
- [ ] tests: the export contains every table that has a `team_id` (the test reads the schema, so a new table
      cannot be forgotten), deletion leaves nothing behind after the grace period, undo works within it
**You check:** export your own team and open the zip.

### Step 5.07 · Operator console
**Commit:** `feat: operator console`
**Read first:** steps 5.01, 5.04.
**You do first:** give the list of operator emails. No design file: follow the no-design rule.
**Build:**
- `/operator`, reachable only by users whose verified email is in the `OPERATOR_EMAILS` secret, with its own
  short session and its own audit log.
- List of teams: plan, members, last active day, storage, AI spend, request volume. Waitlist approval.
- Actions: grant a plan, suspend and unsuspend a team (suspended teams are read-only with a banner),
  approve public templates (step 5.11).
- The operator sees numbers, not content: no task text, guides, comments or files. Support access to a
  team's content happens only when that team's owner invites the operator as a guest.
**Done when:**
- [ ] tests: a non-operator gets 404; no content fields in any operator response; every action audited
**You check:** suspend and restore a test team.

### Step 5.08 · Monitoring and alerts
**Commit:** `chore: monitoring and alerts`
**Read first:** step 1.04; current Cloudflare docs on Workers analytics, logs and notifications.
**You do first:** choose where alerts go (email or a chat webhook).
**Build:**
- A scheduled check that alerts the owner when: errors pass a threshold, the cron has not run for 15
  minutes, the daily request, D1 or storage use passes 70% of the plan's limit, backups did not run, AI
  spend passes 80% of the global budget, or email bounces spike.
- `GET /api/health` reports the database, storage and cron status for an outside uptime checker.
- A public status note the owner can set by hand ("we know about X"), shown as a banner in the app.
- `docs/runbook.md` gains a section for each alert: what it means and what to do.
**Done when:**
- [ ] each alert tested by forcing its condition locally
**You check:** set up a free outside uptime check on the health URL.

### Step 5.09 · Scale check
**Commit:** `perf: scale check`
**Needs:** the paid Workers plan before this step, because the test cannot fit in the free daily limits.
**Read first:** steps 2.14, 3.08; current Cloudflare limits for Workers, D1, R2 and Durable Objects on the paid plan.
**You do first:** move to the paid plan and tell Claude Code.
**Build:**
- Seed staging with 300 synthetic teams of 10 people and a year of tasks. Run a load script that behaves
  like 200 people working at once for 20 minutes.
- Report: the slowest endpoints, D1 rows read and written per request, database size and its growth per
  team per month, Durable Object and request counts, and the cost per active team per month.
- Fix what the report shows: missing indexes, queries that scan, pages that load too much.
- `docs/scale.md`: the measured ceilings, the number of teams at which the single database gets close to
  its size limit, and the plan for that point (a database per team, or a move to another database), with
  the work each would take.
**Done when:**
- [ ] the report and `docs/scale.md` exist; no endpoint in normal use reads more than 200 rows
**You check:** read `docs/scale.md` and decide the number of teams at which to act.

### Step 5.10 · Share links and guests
**Commit:** `feat: share links and guests`
**Read first:** the permission table in step 1.07; fixed decision 9; step 1.15.
**You do first:** none. No design file: follow the no-design rule.
**Build:**
- Guests: a member with role guest is invited to specific branches and can read them and nothing else.
- Share link for a branch (owners, admins and that branch's lead): an unguessable URL that shows a
  read-only view of that branch: its part of the map, health, task titles and statuses, and progress.
  Options per link: an expiry date (default 30 days), a passcode, and whether to show people's names.
- Never shown through a share link: comments, check-ins, guides, files, prompts, emails.
- Links can be revoked at once; each view is counted; the list of live links is on the team's settings page.
- The shared page is rate limited, sets no cookies, is `noindex`, and carries "Made with TishU".
**Done when:**
- [ ] tests: the response for a share link contains only the allowed fields (checked field by field);
      revoked, expired and wrong-passcode links return 404; passcode attempts are limited
**You check:** send a link to someone outside the team and ask what they could see.

### Step 5.11 · Public template gallery
**Commit:** `feat: template gallery`
**Read first:** steps 2.09, 5.07.
**You do first:** write the first five templates yourself, from playbooks that worked for your team.
No design file: follow the no-design rule.
**Build:**
- An owner or admin can submit a template or playbook to the public gallery. Submitting makes a copy with
  people's names, project names and anything team-specific removed; they preview exactly what will be public.
- Nothing is listed until an operator approves it. Operators can remove a listing at any time.
- Public pages (rate limited, indexable): the gallery by category, and one page per template showing its
  steps, checklists and guide text.
- "Use this template" for a signed-in owner, admin or lead copies it into their team. Signed-out visitors
  are sent to sign in first and returned to the template.
- A count of uses per template; a report button.
**Done when:**
- [ ] tests: the public copy contains no member, project or team identifiers; unapproved templates are
      unreachable; copying respects the permission table
**You check:** publish one, approve it as operator, and use it from another team.

### Step 5.12 · Hiring pipeline with trial tasks
**Commit:** `feat: hiring pipeline`
**Read first:** steps 1.05, 1.13, 2.09, 5.02; fixed decision 9.
**You do first:** decide how long applicant data is kept (default 90 days). No design file: follow the no-design rule.
**Build:**
- An owner or admin creates an opening: title, description, questions (short text only), and an optional
  trial task taken from a template. Each opening has a public page and form (rate limited, honeypot, a
  consent line saying what is stored and for how long).
- Tables `openings`, `applicants` (name, email, answers, status: new / trial / accepted / declined, created_at).
- Sending a trial: the applicant gets an email; they sign in and can see only their trial task and its
  guide, and can submit it. They are not a member and see nothing else of the team.
- Review uses the normal submit-and-review screen. "Accept" turns the applicant into an invited member with
  a role, projects, end date and optional onboarding playbook. "Decline" sends a short, polite email.
- Applicant data is deleted automatically after the retention period unless they became a member.
**Done when:**
- [ ] tests: an applicant can reach exactly one task and nothing else; conversion to member; automatic
      deletion on a fake clock; form spam limits
**You check:** apply to your own opening from another account and do the trial task.

### Gate E · Ready for strangers and payments
**Commit:** `test: security gate E`
**Read first:** Gates A and C; every unauthenticated route in the app.
**You do first:** if you can afford it, pay an independent security reviewer to test staging before real
payments start. You cannot read the code yourself, so this is the one place an outside pair of eyes matters most.
**Build:** act as a reviewer who did not write this code. Produce:
- a list of every route, with its auth, permission check, team filter, validation and rate limit;
- an attempt, for each kind of object, to read and to change it from another team, from a lower role, as a
  guest, as an applicant and through a share link;
- a check of every public page for leaked fields;
- a check of the webhook endpoints, file downloads, the connector and the AI features against their rules;
- a failing test for every gap, then the fix.
**Done when:**
- [ ] the tables are complete with no gaps left, and the outside reviewer's findings (if any) are closed
**You check:** tag `v2.0.0` and open team creation to the waitlist.
