# Phase 6 — Integrations

**When this phase is finished:** TishU connects to the tools a small team already uses: code on GitHub,
their calendars, their inbox and their chat. Every member can connect their own Claude. There is a public
API, and a guide exists for building the phone app.

Steps in this phase are independent of each other after 6.01 and can be done in any order.

Start with a kickoff session: re-read this file against what was built and propose edits.

---

### Step 6.01 · Public API, access tokens and webhooks
**Commit:** `feat: public api, tokens, webhooks`
**Read first:** every route in apps/worker/src/routes/; step 3.01.
**You do first:** none. No design file: follow the no-design rule.
**Build:**
- A versioned public API under `/api/v1` covering tasks, checklists, comments, projects, guides, check-ins
  and members (read). It reuses the same handlers, `can()` checks and team filters as the app.
- Personal access tokens: created in settings, shown once, stored as hashes, bound to one member of one
  team, with scopes (`read`, `write`) and an optional expiry. A token can never do more than its member can.
- Outgoing webhooks (owners and admins): a URL, chosen events (task created, status changed, submitted,
  approved, check-in blocked), and a signing secret. Deliveries are signed, retried with backoff, logged,
  and turned off after repeated failures. Webhook URLs must be https and must not point at private or local addresses.
- API reference generated from the Zod schemas, published at `/developers`.
- Per-token rate limits; tokens listed and revocable; every token write is audited with source `api`.
**Done when:**
- [ ] tests: scopes, expiry, revocation, team isolation, a token whose member was revoked stops working,
      webhook signing and retries, refusal of private-address URLs
**You check:** create a token and fetch your tasks with `curl`.

### Step 6.02 · GitHub
**Commit:** `feat: github integration`
**Needs:** a GitHub App registered by the owner.
**Read first:** steps 1.10, 1.13; GitHub's current documentation for GitHub Apps and webhooks.
**You do first:** register the GitHub App with the permissions Claude Code lists (read-only on pull
requests and metadata), and run the `wrangler secret put` commands for its keys.
**Build:**
- An owner or admin connects the team to chosen repositories by installing the app. A repository can be
  linked to a branch of the project tree.
- A task key (`KOV-42`) in a branch name, pull request title or description links that pull request to the
  task. The task shows its pull requests with state and a link.
- Team setting, per repository: opening a pull request moves the task to in progress; merging it proposes
  "submitted" with the pull request as the link. It never marks a task done by itself.
- The webhook endpoint verifies GitHub's signature and is safe to receive twice. TishU stores titles, states
  and links only; never code.
- Disconnecting removes the installation and stops updates.
**Done when:**
- [ ] tests with recorded webhooks: key parsing, linking, each setting, bad signature, repeated delivery,
      a key from another team is ignored
**You check:** open a pull request with a task key in its title on a test repository.

### Step 6.03 · Calendar feed
**Commit:** `feat: calendar feed`
**Read first:** steps 1.10, 2.08; fixed decision 9.
**You do first:** none.
**Build:**
- A private calendar feed (ICS) per member: their task deadlines, and optionally the deadlines of branches
  they own. The URL carries an unguessable token, can be reset, and is rate limited.
- Events carry the task key, title and a link back; no descriptions, guides or comments.
- Instructions in settings for subscribing from Google Calendar, Apple Calendar and Outlook.
- Optional later extension, only if the owner asks: writing events directly into Google Calendar. That
  needs a sensitive Google permission and Google's review of the app, which can take weeks; plan it as its own step.
**Done when:**
- [ ] tests: the feed validates as ICS, shows the right times in two timezones, a reset token kills the old URL
**You check:** subscribe from your phone's calendar and see a deadline appear.

### Step 6.04 · Email in
**Commit:** `feat: email to task`
**Needs:** inbound email on your domain.
**Read first:** steps 3.09, 5.02; current Cloudflare docs for Email Routing and Email Workers, or the chosen
service's inbound documentation.
**You do first:** set up inbound email for a subdomain such as `in.<domain>` (Claude Code gives the clicks).
**Build:**
- Each member gets a private address. An email sent or forwarded to it becomes a draft in their Captured
  list (step 3.09): subject as title, body as description, attachments through the normal upload checks.
- Accept mail only when the sender passes SPF or DKIM and matches the member's own verified email. Anything
  else is dropped and counted, never bounced with details.
- HTML email is converted to plain text; nothing from the email is rendered as HTML.
- Size and daily limits per member. The address can be reset.
**Done when:**
- [ ] tests with sample messages: accepted, wrong sender, failed authentication, oversize, an HTML body with
      a script, an attachment of a refused type
**You check:** forward a real email and turn the draft into a task.

### Step 6.05 · Chat notifications
**Commit:** `feat: chat webhooks`
**Read first:** steps 1.17, 6.01.
**You do first:** create an incoming webhook in your team's chat tool, if it has one.
**Build:**
- Owners and admins add an incoming-webhook URL for Slack, Discord or any tool with the same pattern, pick
  a channel label and choose events: daily summary, weekly review published, task approved, check-in blocked.
- Messages contain a title and a link back to TishU, never the body of a task, guide or check-in.
- The same URL safety rules, retries and failure handling as step 6.01.
**Done when:**
- [ ] tests for each event's message and for delivery failure handling
**You check:** post the daily summary into a test channel.

### Step 6.06 · The connector for every member
**Commit:** `feat: connector for all roles`
**Read first:** step 3.01 and its tests; fixed decision 11; Gate E.
**You do first:** none.
**Build:**
- Leads, members and guests may now approve the connector. The consent screen shows what their role allows.
- Tool lists depend on the role: a member gets their own tasks, the guides and prompts they can see, posting
  a check-in, ticking checklist items, commenting and submitting work. Leads get create and assign inside
  their branches. Guests get read tools for shared branches only.
- Every call still runs through `can()` as that member. A team setting lets owners turn the connector off
  for everyone below admin.
- `docs/connector.md` gains a section for members.
**Done when:**
- [ ] a test for each role against each tool, driven from the permission table
- [ ] Gate E's cross-team and lower-role attempts re-run through the connector
**You check:** connect as a member and ask "what is my task and how do I do it?".

### Step 6.07 · The phone app guide
**Commit:** `docs: mobile build guide`
**Read first:** the whole repo layout; steps 1.06, 2.02, 3.08, 3.09; current Expo documentation.
**You do first:** decide whether the phone app is needed yet. The installed web app already gives the home
screen icon, push and share-to-TishU on Android; check what is still missing for your team on iPhone.
**Build:** no app code in this step. Write `docs/mobile-guide.md` in the same step format as this guide:
- which packages/shared code the app reuses and anything that must change to keep it free of DOM APIs;
- sign-in on a phone with the system browser and the existing "verified identity → session" function;
- push through the platform's services, replacing web push for app users;
- the screens in priority order: My day, task with guide, submit, check-in, inbox, map;
- store accounts, review rules and costs the owner must arrange, listed under **Needs:**;
- a step list of the same size and shape as Phase 1.
**Done when:**
- [ ] the guide exists and the owner has decided whether and when to start it
**You check:** read the **Needs:** list before committing to a date.
