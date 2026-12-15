# TishU runbook

What to do when something goes wrong in production. Every command here runs in PowerShell, in a terminal set up like this first:

```powershell
$root = "C:\Users\Partha\Documents\TishU"
$env:PATH = "$root\.tools\node;$env:PATH"; $env:COREPACK_HOME = "$root\.tools\corepack"
cd "$root\apps\worker"
```

Examples use `--env production`. Use `--env staging` to practise.

| Something happened | Go to |
| --- | --- |
| Data was deleted or damaged in the last 7 days | [Restore with Time Travel](#restore-with-time-travel) |
| The damage is older than 7 days, or the database is gone | [Restore from an export](#restore-from-an-export) |
| A device or session may have been stolen | [Sign everyone out](#sign-everyone-out) |
| A secret may have leaked | [Rotate the VAPID keys](#rotate-the-vapid-keys), [Rotate the Google client secret](#rotate-the-google-client-secret) |
| No owner can get in | [Every owner is locked out](#every-owner-is-locked-out) |
| You need to stop all changes for a while | [Take the app read-only](#take-the-app-read-only) |
| The app shows error 1027 | [Error 1027](#error-1027-daily-limit-reached) |
| An alert arrived | [Monitoring and alerts](#monitoring-and-alerts), then the alert's own section |
| People need to know something is wrong | [Set the status note](#set-the-status-note) |

## What the backups cover

| Data | Protected by | Not protected |
| --- | --- | --- |
| Database (D1) | Time Travel for 7 days on the free plan, plus a daily export kept for 30 days in the private `tishu-backups` bucket | Anything since the last export, once it's older than Time Travel's 7 days |
| Attachments (R2) | **Nothing.** Neither backup includes the files | A deleted file is gone. A restored database can list a file that no longer exists |
| Quick Send (KV) | Nothing, on purpose: clips are short-lived and encrypted | |
| Worker secrets | Nothing: Cloudflare can't show them again | Keep the Google client secret and VAPID private key somewhere safe when you create them |

An export holds names, emails, comments and hashed session tokens, so treat a downloaded copy as private and delete it when you're done. It holds no Google client secret or VAPID private key.

The export runs every day at 02:00 IST (`.github/workflows/backup.yml`). GitHub emails you if it fails. To run one now: Actions → Backup → Run workflow.

The bucket deletes exports older than 30 days by itself, through a lifecycle rule you add once when you create it:

```powershell
pnpm exec wrangler r2 bucket lifecycle add tishu-backups keep-30-days production/ --expire-days 30
pnpm exec wrangler r2 bucket lifecycle list tishu-backups
```

The second command should show the rule. At a few MB a day, 30 exports stay far inside R2's free 10 GB.

## Restore with Time Travel

The first choice for anything in the last 7 days. It rewinds the whole database in place, including search, so everything saved after that moment is lost. Attachments don't rewind.

1. Tell the team to stop using the app.
2. Check what you're restoring to. Use a time just **before** the damage, in UTC (IST minus 5:30). This example is an hour ago:
   ```powershell
   $when = (Get-Date).ToUniversalTime().AddHours(-1).ToString("yyyy-MM-ddTHH:mm:ssZ")
   pnpm exec wrangler d1 time-travel info DB --env production --timestamp=$when
   ```
3. Restore, and confirm when asked:
   ```powershell
   pnpm exec wrangler d1 time-travel restore DB --env production --timestamp=$when
   ```
4. **Save the bookmark it prints.** It's the way to undo this restore:
   ```powershell
   pnpm exec wrangler d1 time-travel restore DB --env production --bookmark=<the bookmark it printed>
   ```
5. Open the app and check the data, then tell the team what was lost.

If anyone signed in after that moment, they're signed out and sign in again with Google. Anyone who joined after it is gone from the team and needs a new invite.

## Restore from an export

For damage older than 7 days, or a lost database. This makes a **new** database and points the Worker at it. It can't overwrite live data: the script refuses any database that isn't empty.

**How far this has been tested:** an export from real staging restored into a local database, and a local export compared row by row with its restored copy. Loading an export into a real, new D1 database hasn't been done yet, so practise this on staging before you need it.

1. Find the export you want, under Storage & Databases → R2 → `tishu-backups` → `production/` in the Cloudflare dashboard. Then download it:
   ```powershell
   pnpm exec wrangler r2 object get tishu-backups/production/2026-11-08.sql --file backup.sql --remote
   ```
2. Create the new database. **If Wrangler offers to add it to your config, answer No.** That edit also reformats the whole file.
   ```powershell
   pnpm exec wrangler d1 create tishu-db-production-restored
   ```
   Copy the `database_id` it prints.
3. Load the export. This also rebuilds search, which isn't in the export, and prints row counts:
   ```powershell
   pnpm restore-backup --database tishu-db-production-restored --remote --file backup.sql
   ```
4. Check the counts look right. Don't use a plain `wrangler d1 execute --file` for this: search wouldn't be rebuilt, and no migration would rebuild it later.
5. Point production at it: in `apps/worker/wrangler.jsonc`, under `env.production`, change `database_name` and `database_id`. Commit, merge, then tag a new `v*` release to deploy.
6. Delete `backup.sql`. Keep the old database until you're sure.

## Sign everyone out

Ends every session on every device, including yours. Their push subscriptions go with their sessions. Nobody loses any data.

```powershell
pnpm exec wrangler d1 execute DB --env production --remote --command "DELETE FROM sessions"
```

Everyone, you included, signs in again with **Continue with Google**. Nobody needs a new invite: their member rows stay linked to their Google accounts.

To end **one** person's access, you don't need this: revoke them on the Members screen.

## Rotate the VAPID keys

If the private key leaks, someone could send pushes to anyone subscribed. One pair serves every environment, so do all of them. Everyone has to tap Allow again afterwards.

1. Generate a new pair. This prints both keys in this terminal, so close it when you're done:
   ```powershell
   node -e "(async () => { const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']); const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey); const pub = Buffer.from(await crypto.subtle.exportKey('raw', pair.publicKey)).toString('base64url'); console.log('PUBLIC  ' + pub); console.log('PRIVATE ' + jwk.d); })()"
   ```
2. Replace the private key. Paste the new value when asked:
   ```powershell
   pnpm exec wrangler secret put VAPID_PRIVATE_KEY --env staging
   pnpm exec wrangler secret put VAPID_PRIVATE_KEY --env production
   ```
   Also replace it in `apps\worker\.dev.vars`.
3. Replace all three `VAPID_PUBLIC_KEY` values in `apps/worker/wrangler.jsonc`. Commit, merge, then tag a new `v*` release to deploy.
4. Remove the old subscriptions, which only work with the old key:
   ```powershell
   pnpm exec wrangler d1 execute DB --env staging --remote --command "DELETE FROM push_subscriptions"
   pnpm exec wrangler d1 execute DB --env production --remote --command "DELETE FROM push_subscriptions"
   ```
5. Tell everyone to tap Allow again. Until they do, their inbox still works but no pushes arrive.

Between steps 2 and 3 pushes fail, because the two keys don't match. Nothing else breaks.

## Rotate the Google client secret

If the secret leaks, someone could pose as TishU to Google. Rotating it signs nobody out: sessions are TishU's own.

1. Google Cloud console → **APIs & Services** → **Credentials** → the TishU web client → **Add secret**. Copy the new secret. Keep the old one for now.
2. Replace it in each environment. Paste the new value when asked:
   ```powershell
   pnpm exec wrangler secret put GOOGLE_CLIENT_SECRET --env staging
   pnpm exec wrangler secret put GOOGLE_CLIENT_SECRET --env production
   ```
   This takes effect in seconds, with no deploy.
3. Sign out and back in on staging, then on production, to check sign-in works.
4. Back in the Google console, **disable** the old secret, then delete it.

If the client **id** has to change too (a new client), also replace `GOOGLE_CLIENT_ID` the same way and add the redirect addresses to the new client, as in `docs/deploy-setup.md`.

## Every owner is locked out

For when no owner can sign in, for example the only owner lost their Google account. This points the team's first owner at a new Google address. It signs that owner out everywhere, keeps their name and history, and writes `owner.email_set` to the audit log.

```powershell
pnpm admin:bootstrap --env production --set-owner-email --email new.address@example.com
```

Then sign in with Google as that address. If another owner can still sign in, ask them first: they can change the address on the Members screen, with no command.

## Take the app read-only

Stops every change while people can still sign in, look at everything and sign out. Use it while you check a restore, investigate an incident, or wait out a D1 write limit. Changes show "TishU is read-only for a short while, so changes can't be saved. You can still look at everything." The cron waits too.

Turn it on (enter `1` when asked):
```powershell
pnpm exec wrangler secret put READ_ONLY --env production
```

Turn it off:
```powershell
pnpm exec wrangler secret delete READ_ONLY --env production
```

Both take effect in seconds with no deploy. Anything other than exactly `1` counts as off. A summary or nudge whose time passed while it was on is skipped for that day; reminders and the rest pick up on the next run.

## Error 1027: daily limit reached

The Worker has used up the free plan's 100,000 requests for the day, and every request fails until the limit resets at **00:00 UTC, which is 05:30 IST**. Staging and production share this limit. Nothing is lost.

1. See what used them: Cloudflare dashboard → Workers & Pages → each Worker → Metrics.
2. Stop anything you control that's using requests, such as a load test.
3. Then either wait for the reset, or upgrade to the Workers Paid plan in the dashboard if the team can't wait. Check the current price there.
4. If it happens again, find out why before the next reset. A normal day for 15 people should be far below the limit: `docs/load-report.md` has the measurements.

D1 has limits of its own, at 5 million rows read and 100,000 written a day. They reset at the same time. Hitting one shows as failed requests rather than error 1027, and Workers Logs names D1 as the cause.

## Monitoring and alerts

Every cron run (every 5 minutes) ends with a check. Server errors and the cron's own gap are checked every time; the
rest once an hour. An alert is sent when its condition starts, again every 12 hours while it lasts, and once more with
"Resolved:" when it ends. Each one names the section below to go to.

Alerts go to every address in `ALERT_EMAIL` and to the chat webhook in `ALERT_WEBHOOK_URL` (Slack, Discord or Google
Chat), whichever are set. Every alert is also in Workers Logs as an `Alert` line, so none is lost when neither is set.

From outside, an uptime checker calls `https://<your domain>/api/health` every few minutes. It answers 200 when the
database, file storage and cron are fine, and 503 with the part that isn't when one is down. That is the only thing
that notices when the whole Worker, or the cron itself, has stopped. `deploy-setup.md` section 5d sets it up.

The usage alerts need `ANALYTICS_ACCOUNT_ID` and `ANALYTICS_API_TOKEN`. Without them the requests and database-rows
alerts don't run, and the file storage alert counts attachments only. The limits come from `CLOUDFLARE_PLAN`
(`free` unless it's set to `paid`). If Cloudflare changes its prices, update `PLAN_LIMITS` in
`apps/worker/src/monitor/config.ts`.

## Set the status note

A short line every signed-in person sees at the top of every screen, such as "Email is slow today. We're on it."

1. Open `/operator` and sign in.
2. Open the Status tab, write the message (up to 280 characters, plain text), pick Information or Warning, and save.
3. Clear it from the same tab when it's over. Both are in the operator log.

People see a change within 5 minutes, or straight away on their next page load.

## Alert: server errors

More requests than the threshold (25 in 15 minutes unless `ALERT_ERRORS_15M` says otherwise) answered with a 5xx, or
cron runs failed.

1. Workers Logs → filter on level `error` for the last 30 minutes. Each line has a `requestId`; follow one to see the
   route and the cause.
2. If a deploy went out just before, roll it back: Workers & Pages → tishu → Deployments → the previous one → Rollback.
3. If the cause is D1 (`D1_ERROR` in the cause), see [Alert: near a daily limit](#alert-near-a-daily-limit): a limit
   reached shows up as errors first.
4. If it will take a while, [set the status note](#set-the-status-note).

## Alert: scheduled jobs stopped

The cron didn't run for more than 15 minutes. This alert arrives when it runs again, so by then it's working; the
outside uptime check is what tells you while it's stopped.

1. Check whether the app was read-only for that time ([Take the app read-only](#take-the-app-read-only)). The cron
   waits then, on purpose.
2. Otherwise check Workers & Pages → tishu → Settings → Triggers: the `*/5 * * * *` cron must be there.
3. Workers Logs → `Cron run failed` lines say why a run failed.
4. Summaries and nudges whose time passed meanwhile are skipped for the day; reminders and the rest catch up on the
   next runs. Nothing else needs doing.

## Alert: near a daily limit

Requests, database rows read or database rows written reached 70% of the day's limit (UTC day). On the free plan the
app stops when one reaches 100%, until 00:00 UTC (05:30 IST).

1. The alert says which one and how much. Workers & Pages → tishu → Metrics, and Storage & Databases → D1 →
   tishu → Metrics, show what's using it.
2. Stop anything you control that's adding to it, such as a load test.
3. If it is real use and the day isn't nearly over, decide whether to upgrade to Workers Paid before it runs out
   (check the price in the dashboard), or to [take the app read-only](#take-the-app-read-only) for writes.
4. Then set `CLOUDFLARE_PLAN` to `paid` so the alerts compare against the paid plan.

## Alert: database size

The database reached 70% of its size limit (500 MB free, 10 GB paid).

1. Storage & Databases → D1 → tishu shows the size.
2. The biggest tables are usually activity and the email log. Both are trimmed by the daily jobs; check Workers Logs
   for `Daily job failed` lines if they've grown.
3. If it is real growth, plan the move to the paid plan before it fills: a full database refuses every write.

## Alert: file storage

Files reached 70% of the storage included in the plan (10 GB). The alert says "attachments only" when the analytics
secrets aren't set, which leaves out exports and backups, so the real figure is higher.

1. Storage & Databases → R2 shows each bucket's size.
2. Team exports are deleted by the app after a week, with a lifecycle rule on the files bucket as a backstop
   (`docs/plans/5.06.md`), and backups after 30 days by the rule on `tishu-backups`
   ([What the backups cover](#what-the-backups-cover)). Check both rules exist.
3. Past 10 GB R2 bills per GB-month rather than stopping. Check the price in the dashboard before it's reached.

## Alert: backup didn't run

The newest export in `tishu-backups/production/` is more than 26 hours old, or there is none. Only production checks
this.

1. GitHub → Actions → Backup: open the last run and read why it failed. A secret that expired or a token without R2
   access are the usual causes.
2. Run the workflow again from the same page (Run workflow), and check a new file appears under `production/`.
3. Until it works, Time Travel still covers the last 7 days.

## Alert: AI spend

AI spend this calendar month (UTC), across every team, reached 80% of `AI_GLOBAL_MONTHLY_BUDGET_USD`.

1. The operator console's Teams tab shows each team's AI use this month; see who is using the most.
2. Check the Anthropic console's usage page for the real bill: TishU's figure is an estimate.
3. Either raise this budget (`pnpm exec wrangler secret put AI_GLOBAL_MONTHLY_BUDGET_USD --env production`) or
   lower the most any one team may spend (`AI_TEAM_MONTHLY_BUDGET_USD`), which stops a team's AI for the rest of the
   month once it's used. This alert only warns; it stops nothing itself.

## Alert: email bounces

At least 5, and at least 5%, of the emails sent in the last day bounced or were marked as spam. Email services
suspend senders that stay above a few percent.

1. Your email service's dashboard lists the bounces and their reasons. TishU keeps only a hash of each address.
2. A burst of invites to mistyped addresses is the usual cause; it passes on its own.
3. Spam complaints matter more. If they're climbing, check the sending domain's SPF, DKIM and DMARC records in the
   email service, and that summaries and nudges still carry the unsubscribe link.
