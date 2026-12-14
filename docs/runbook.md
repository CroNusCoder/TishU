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
