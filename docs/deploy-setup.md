# Deploy setup

Everything here needs the owner's accounts, so Claude Code never does it. The workflow is
`.github/workflows/deploy.yml`: a push to `main` deploys staging, and a `v*` tag deploys production. Both run
install, typecheck, lint, test and build, then check the deploy config, apply D1 migrations and deploy.

What's already done: staging's D1, R2 and KV, and production's D1, R2 and `CLIPS` KV, exist and their IDs are in
`apps/worker/wrangler.jsonc`. What's left is in the checklist at the end.

## 1. Cloudflare resources

In `apps/worker`, signed in with `pnpm exec wrangler login`:

```bash
# Production's cache (step 1.02 added CACHE; staging already has one).
pnpm exec wrangler kv namespace create tishu-cache-production
```

It prints an ID. In `apps/worker/wrangler.jsonc`, under `env.production.kv_namespaces`, add
`{ "binding": "CACHE", "id": "<that id>" }`, then commit. If Wrangler offers to edit the config for you, answer No:
that edit reformats the whole file.

Until this is done, a production deploy stops at "Check the deploy config" with the message
`KV binding CACHE is missing`. You can run the same check yourself:
`node scripts/check-deploy-config.mjs production`.

The rate limits (step 1.08) use Cloudflare's rate-limiting binding, set up by the deploy itself from
`wrangler.jsonc`; there is nothing to create. If the first deploy says the binding isn't available on your plan,
tell Claude Code, which will move the limits to a small Durable Object instead.

For a brand-new environment the full list is `wrangler d1 create`, `wrangler r2 bucket create` and
`wrangler kv namespace create` for `DB`, `FILES`, `CLIPS` and `CACHE`. The daily backups also use a private bucket,
`tishu-backups`, which the Worker never touches. After creating it, add its 30-day rule once:
`pnpm exec wrangler r2 bucket lifecycle add tishu-backups keep-30-days production/ --expire-days 30`.

## 2. The domain

1. Cloudflare dashboard → **Domain Registration** → **Register Domains**, search for the name and buy it. (If you
   buy it somewhere else: dashboard → **Add a domain** → enter it → **Free** plan → copy the two nameservers to your
   registrar, and wait for Cloudflare to say the domain is active.)
2. Tell Claude Code the domain. It adds these to `wrangler.jsonc`, and the next deploys attach them:
   - production: `"routes": [{ "pattern": "<domain>", "custom_domain": true }]`
   - staging: `"routes": [{ "pattern": "staging.<domain>", "custom_domain": true }]`

   To do it by hand instead: **Workers & Pages** → `tishu-production` → **Settings** → **Domains & Routes** →
   **Add** → **Custom domain** → type the domain → **Add domain**. Then the same on `tishu-staging` with
   `staging.<domain>`.

3. Uploaded files are served from their own hostname (step 2.06), so a file can never run as part of the app. Add
   these too, the same way, and tell Claude Code once they're active:
   - production: `files.<domain>` on `tishu-production`
   - staging: `files-staging.<domain>` on `tishu-staging`

   Then set `FILES_ORIGIN` in `wrangler.jsonc` to `https://files.<domain>` (production) and
   `https://files-staging.<domain>` (staging). Deploys refuse to start until it's set, because without it nobody can
   open a file.
4. Change the `STAGING_URL` variable (step 4) to `https://staging.<domain>`.

Do this before anyone else joins: sign-in, installed apps and push permission all belong to one web address.

## 3. The Cloudflare API token

Dashboard → **My Profile** → **API Tokens** → **Create Token** → **Create Custom Token**. Name it
`tishu-github-deploy` and give it:

| Scope   | Permission         | Access |
| ------- | ------------------ | ------ |
| Account | Workers Scripts    | Edit   |
| Account | D1                 | Edit   |
| Account | Workers KV Storage | Edit   |
| Account | Workers R2 Storage | Edit   |
| Account | Account Settings   | Read   |
| User    | User Details       | Read   |
| User    | Memberships        | Read   |
| Zone    | Zone               | Read   |
| Zone    | DNS                | Edit   |
| Zone    | Workers Routes     | Edit   |

Under **Account Resources** pick your account only, and under **Zone Resources** pick **Specific zone** → your
domain. The three Zone rows are for the custom domains; add them once the domain exists. Copy the token when it's
shown: Cloudflare shows it once.

## 4. GitHub secrets and variables

Repo → **Settings** → **Secrets and variables** → **Actions**:

| Kind     | Name                    | Value                                                                     |
| -------- | ----------------------- | ------------------------------------------------------------------------- |
| Secret   | `CLOUDFLARE_API_TOKEN`  | The token from step 3                                                     |
| Secret   | `CLOUDFLARE_ACCOUNT_ID` | The Account ID on the **Workers & Pages** overview page                   |
| Variable | `STAGING_URL`           | `https://staging.<domain>` (or the workers.dev address until there's one) |

Until `STAGING_URL` is set, the smoke test after a staging deploy is skipped.

**Settings** → **Environments** → **production** → **Required reviewers** → add yourself, so a production deploy
waits for your click.

## 5. Worker secrets

Set each one per environment with `pnpm exec wrangler secret put <NAME> --env staging` and again with
`--env production`, from `apps/worker`. Never commit them, and use a different value for each environment.

| Name                   | Needed from | Value                                                                          |
| ---------------------- | ----------- | ------------------------------------------------------------------------------ |
| `VAPID_PRIVATE_KEY`    | now         | The private half of the VAPID key pair (see the push step)                     |
| `GOOGLE_CLIENT_ID`     | 1.06        | The OAuth client's ID, from Google Cloud (below)                               |
| `GOOGLE_CLIENT_SECRET` | 1.06        | The same client's secret                                                       |
| `FILES_SIGNING_KEY`    | 2.06        | Signs file links. Any random text of 32+ characters: `openssl rand -base64 32` |
| `MICROSOFT_CLIENT_ID`  | 5.03        | Optional. The Entra app registration's Application (client) ID (below)         |
| `MICROSOFT_CLIENT_SECRET` | 5.03     | Optional. A client secret from the same registration                           |
| `OPERATOR_EMAILS`      | 5.07        | The Google addresses that may use `/operator`, separated by commas              |
| `ANALYTICS_ACCOUNT_ID` | 5.07        | Optional, for request counts in the operator console (section 5c)               |
| `ANALYTICS_API_TOKEN`  | 5.07        | Optional, the same (section 5c); also used by the usage alerts (5d)             |
| `ALERT_EMAIL`          | 5.08        | Where alerts are emailed, separated by commas (section 5d)                      |
| `ALERT_WEBHOOK_URL`    | 5.08        | Optional, an https Slack, Discord or Google Chat webhook for alerts (5d)        |
| `CLOUDFLARE_PLAN`      | 5.08        | Optional, `free` (the default) or `paid`: which limits the usage alerts use     |
| `ALERT_ERRORS_15M`     | 5.08        | Optional, server errors in 15 minutes that raise an alert (default 25)          |
| `AI_GLOBAL_MONTHLY_BUDGET_USD` | 5.08 | Optional, all teams' AI spend a month; an alert at 80% of it              |

There are no pairing codes any more (step 1.07), so `CODE_PEPPER` is no longer used. If you set it earlier you can
delete it with `pnpm exec wrangler secret delete CODE_PEPPER --env <staging|production>`. Later steps add their own secrets; each step's "You do first"
says which.

### Google sign-in (step 1.06)

Without both Google secrets the Join screen says sign-in is unavailable, and nobody can get in.

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project for TishU.
2. **APIs & Services → OAuth consent screen**: choose **External**; add only the `openid`, `email` and
   `profile` scopes; then **Publish app**. An app left in Testing only lets in the test users you list.
3. **APIs & Services → Credentials → Create credentials → OAuth client ID**, type **Web application**. Add these
   **Authorised redirect URIs**:
   - `http://localhost:5173/api/auth/google/callback` and `http://localhost:8787/api/auth/google/callback`
     (only if you want to try real Google locally)
   - `https://<staging domain>/api/auth/google/callback`
   - `https://<production domain>/api/auth/google/callback`
4. Copy the client ID and secret, and set them with `wrangler secret put GOOGLE_CLIENT_ID` and
   `wrangler secret put GOOGLE_CLIENT_SECRET` for staging and again for production.
5. Locally you need none of this: `.dev.vars` sets both to `fake`, which shows a stand-in Google page where you
   type any invited email. `fake` is refused everywhere except `ENVIRONMENT=local`. To try real Google locally,
   put the real values in `apps/worker/.dev.vars` instead.

### Microsoft sign-in (step 5.03, optional)

Without both Microsoft secrets the Microsoft button simply doesn't show. The steps, including the `email` and
`xms_edov` optional claims that let TishU trust a work account's address, are in `docs/plans/5.03.md` under
"You do". Redirect URIs: `https://<staging domain>/api/auth/microsoft/callback` and the production one. Locally
`.dev.vars` sets both to `fake`, which shows a stand-in page.

The email-code sign-in needs no setup of its own: it shows once email works (step 5.02).

### The first owner

After the first deploy to an environment, create the team and invite yourself as owner:

```powershell
pnpm admin:bootstrap --env production --team "<team name>" --timezone Asia/Kolkata --email <your Google address>
```

Then open the app, choose **Continue with Google** and pick that account. It prints nothing secret.

That first team starts on the Team plan with no end (step 5.04). To put a team on a plan by hand, for a team that
pays another way or is given one:

```powershell
pnpm admin:grant-plan --env production --team <team id or slug> --plan team --until 2027-12-31
```

Leave out `--until` for no end; `--plan free` takes a team back to the free limits. Nothing is deleted either way.

Each deployed environment runs a cron trigger every 5 minutes, which sends real reminders and summaries to whoever
is on that environment.

## 5b. Payments (Paddle, step 5.05)

Billing stays off, and the Plan and usage page says "Online payment isn't set up yet", until all of this is done.
Staging uses Paddle's sandbox; production uses the live account. Do each part in both.

1. Create the Paddle account and finish its checks (live only; the sandbox is instant).
2. **Catalog**: a product "TishU Team" with a monthly price. Copy the price id (`pri_…`).
3. **Developer tools → Authentication**: an API key (`pdl_sdbx_…` or `pdl_live_…`) and a client-side token
   (`test_…` or `live_…`).
4. **Developer tools → Notifications**: a destination at `https://<app host>/api/billing/webhook` for
   every `subscription.*` event and `transaction.completed`. Copy its secret key.
5. **Checkout → Checkout settings**: set the default payment link to `https://pay.<domain>/pay`
   (`https://pay-staging.<domain>/pay` in the sandbox), and for live, ask Paddle to approve that domain.
6. Add `pay.<domain>` and `pay-staging.<domain>` as Worker routes, like the files hosts.
7. In `wrangler.jsonc`, for each environment: `BILLING_PROVIDER: "paddle"`, `PADDLE_CLIENT_TOKEN`,
   `PADDLE_PRICE_TEAM` and `BILLING_PAY_ORIGIN`. `PADDLE_ENV` is already `sandbox` on staging and `live` in production.
8. The two secrets:

```powershell
npx wrangler secret put PADDLE_API_KEY --env staging
npx wrangler secret put PADDLE_WEBHOOK_SECRET --env staging
npx wrangler secret put PADDLE_API_KEY --env production
npx wrangler secret put PADDLE_WEBHOOK_SECRET --env production
```

Then on staging: Upgrade, pay with Paddle's test card, and check the page shows the Team plan.

## 5c. The operator console (step 5.07)

`/operator` is TishU's own console. Only the Google addresses in `OPERATOR_EMAILS` can sign in to it; anyone else gets
"couldn't sign in", and every operator address answers 404.

```powershell
npx wrangler secret put OPERATOR_EMAILS --env staging
npx wrangler secret put OPERATOR_EMAILS --env production
```

Request counts are optional. Each signed-in request is counted in Workers Analytics Engine (the `REQUEST_COUNTS`
dataset in `wrangler.jsonc`, free to write). To show them in the console:

1. In the Cloudflare dashboard, open **Workers & Pages → Analytics Engine** and turn it on for the account.
2. Copy the **Account ID** from the account's overview page.
3. **My Profile → API Tokens → Create Token → Custom token** with one permission, **Account → Account Analytics →
   Read**, for this account only.
4. Set both, on each environment:

```powershell
npx wrangler secret put ANALYTICS_ACCOUNT_ID --env staging
npx wrangler secret put ANALYTICS_API_TOKEN --env staging
npx wrangler secret put ANALYTICS_ACCOUNT_ID --env production
npx wrangler secret put ANALYTICS_API_TOKEN --env production
```

Without them the console shows a dash for requests, and everything else works.

## 5d. Monitoring and alerts (step 5.08)

The Worker checks itself at the end of every cron run and sends an alert when something needs you. What each alert
means and what to do is in `docs/runbook.md`, under "Monitoring and alerts".

1. Choose where alerts go. Either or both:
   - Email: set `ALERT_EMAIL` to one or more addresses. Email itself must be set up (step 5.02).
   - Chat: create an incoming webhook in Slack, Discord or Google Chat for a channel only the people running TishU
     read, and set `ALERT_WEBHOOK_URL` to it. It must start with `https://`.

   ```powershell
   npx wrangler secret put ALERT_EMAIL --env production
   npx wrangler secret put ALERT_WEBHOOK_URL --env production
   ```

   With neither set, alerts are only in Workers Logs, as `Alert` lines. Staging can have its own, or none.
2. For the requests and database-rows alerts, set the two analytics secrets from section 5c. The token also needs
   to read D1 and R2 analytics, which **Account Analytics: Read** covers.
3. Optionally set `AI_GLOBAL_MONTHLY_BUDGET_USD` (for the AI spend alert), `CLOUDFLARE_PLAN` (once you move to the
   paid plan) and `ALERT_ERRORS_15M`.
4. Production's Worker reads the backups bucket to check the daily backup ran (`BACKUPS` in `wrangler.jsonc`), so
   `tishu-backups` must exist before the first production deploy with this step.
5. Set up a free outside uptime check (UptimeRobot, Better Stack or similar) on `https://<your domain>/api/health`,
   every 5 minutes, alerting the same people. It answers 503 when the database, file storage or cron is down, and it
   is the only thing that notices when the whole Worker is down.
6. To tell people something is wrong, use the Status tab in `/operator` (runbook: "Set the status note").

## 6. Logs

Workers Logs are on for every environment (`observability` in `wrangler.jsonc`). To read them: **Workers & Pages**
→ the Worker → **Observability** → **Logs**.

Every API response has an `x-request-id` header, and every error reply carries the same id as `requestId`, with the
error in plain words:

```json
{ "error": "not_found", "message": "We couldn't find that.", "requestId": "7f3k9q2a" }
```

Every log line is one JSON object with that `requestId`, so searching the logs for the id someone quotes shows what
happened to their request. Cron runs get an id starting `cron-`. Log lines never hold tokens, full email addresses or
anything a person wrote: emails are masked, long token-like strings are removed, and the code logs only through
`src/lib/log.ts`, which a test enforces.

## 7. Deploying

- Staging: merge to `main`. Watch the **Deploy** action, then open the staging address.
- Production: `git tag v0.1.0 && git push origin v0.1.0`, then approve the run in **Actions**.

## Owner checklist

- [ ] Create production's `CACHE` KV namespace and add its ID (step 1)
- [ ] Buy the domain and tell Claude Code what it is (step 2)
- [ ] Create the API token, with the Zone rows once the domain exists (step 3)
- [ ] Add the two secrets and `STAGING_URL`; add yourself as production reviewer (step 4)
- [ ] Connect `files.<domain>` and `files-staging.<domain>` and set `FILES_ORIGIN` (step 2)
- [ ] Set the Worker secrets for staging and production (step 5)
- [ ] Check the first deploy accepts the rate-limiting binding (step 1)
- [ ] Set up Paddle, the pay hosts and the billing settings (step 5b)
- [ ] Set `OPERATOR_EMAILS`, and optionally the request-count secrets (step 5c)
- [ ] Set `ALERT_EMAIL` and/or `ALERT_WEBHOOK_URL`, and add the outside uptime check on `/api/health` (step 5d)
