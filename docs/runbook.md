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
| A secret may have leaked | [Rotate the VAPID keys](#rotate-the-vapid-keys) or [Rotate CODE_PEPPER](#rotate-code_pepper) |
| The app shows error 1027 | [Error 1027](#error-1027-daily-limit-reached) |

## What the backups cover

| Data | Protected by | Not protected |
| --- | --- | --- |
| Database (D1) | Time Travel for 7 days on the free plan, plus a weekly export kept in the private `tishu-backups` bucket | Anything since the last export, once it's older than Time Travel's 7 days |
| Attachments (R2) | **Nothing.** Neither backup includes the files | A deleted file is gone. A restored database can list a file that no longer exists |
| Quick Send (KV) | Nothing, on purpose: clips are short-lived and encrypted | |
| Worker secrets | Nothing: Cloudflare can't show them again | Keep `CODE_PEPPER` somewhere safe when you create it |

An export holds names, emails, comments and hashed session tokens, so treat a downloaded copy as private and delete it when you're done. It holds no `CODE_PEPPER` or VAPID private key.

The weekly export runs on Sundays at 02:00 IST (`.github/workflows/backup.yml`). GitHub emails you if it fails. To run one now: Actions → Backup → Run workflow.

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

If anyone signed in after that moment, they're signed out and need a new code. So will anyone who joined after it.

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

Everyone needs a new code to get back in, and that includes the admins, so start with your own. It needs that environment's `CODE_PEPPER` in the terminal:

```powershell
$env:CODE_PEPPER = "<the value you saved>"
pnpm admin:bootstrap --env production --reissue
Remove-Item Env:CODE_PEPPER
```

That prints the team code and a new admin code. Join with them, then tap Regenerate next to everyone else on the Members screen.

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

## Rotate CODE_PEPPER

The pepper protects member codes and pairing codes that haven't been used yet. Changing it **doesn't** sign anyone out. It only makes unused codes stop working.

1. Generate a value, and save it somewhere safe. Each environment has its own:
   ```powershell
   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
   ```
2. Set it, pasting the value when asked:
   ```powershell
   pnpm exec wrangler secret put CODE_PEPPER --env production
   ```
3. On the Members screen, tap New code next to anyone still waiting to join.

If you think someone also got into the database, [sign everyone out](#sign-everyone-out) as well.

## Error 1027: daily limit reached

The Worker has used up the free plan's 100,000 requests for the day, and every request fails until the limit resets at **00:00 UTC, which is 05:30 IST**. Staging and production share this limit. Nothing is lost.

1. See what used them: Cloudflare dashboard → Workers & Pages → each Worker → Metrics.
2. Stop anything you control that's using requests, such as a load test.
3. Then either wait for the reset, or upgrade to the Workers Paid plan in the dashboard if the team can't wait. Check the current price there.
4. If it happens again, find out why before the next reset. A normal day for 15 people should be far below the limit: `docs/load-report.md` has the measurements.

D1 has limits of its own, at 5 million rows read and 100,000 written a day. They reset at the same time. Hitting one shows as failed requests rather than error 1027, and Workers Logs names D1 as the cause.
