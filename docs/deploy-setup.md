# Deploy setup

Everything here needs your accounts. The workflow is `.github/workflows/deploy.yml`:
a push to `main` deploys staging, and a `v*` tag deploys production.

## 1. Create the Cloudflare resources

Already done for this project: `wrangler.jsonc` holds the real IDs. The weekly backups also use a private bucket, `tishu-backups`, which the Worker never touches.
If Wrangler offers to add a new resource to your config, answer No: that edit also reformats the whole file. For a new environment, in `apps/worker`:

```bash
pnpm exec wrangler login

pnpm exec wrangler d1 create tishu-db-staging
pnpm exec wrangler r2 bucket create tishu-files-staging
pnpm exec wrangler kv namespace create tishu-clips-staging

pnpm exec wrangler d1 create tishu-db-production
pnpm exec wrangler r2 bucket create tishu-files-production
pnpm exec wrangler kv namespace create tishu-clips-production
```

Each `d1 create` and `kv namespace create` prints an ID. Paste them over the placeholders under `env.staging` and
`env.production` in `apps/worker/wrangler.jsonc`, then commit. R2 buckets have no ID. The placeholders are the IDs made
of zeros.

## 2. Create the Cloudflare API token

Cloudflare dashboard → My Profile → API Tokens → Create Token → Custom token, with these permissions on your account:

| Scope | Permission | Access |
| --- | --- | --- |
| Account | Workers Scripts | Edit |
| Account | D1 | Edit |
| Account | Workers KV Storage | Edit |
| Account | Workers R2 Storage | Edit |
| Account | Account Settings | Read |
| User | User Details | Read |
| User | Memberships | Read |

Copy the token when it's shown: Cloudflare shows it once.

## 3. Create the GitHub repo and add the secrets

Create an empty private repo on GitHub, then in Settings → Secrets and variables → Actions add:

| Kind | Name | Value |
| --- | --- | --- |
| Secret | `CLOUDFLARE_API_TOKEN` | The token from step 2 |
| Secret | `CLOUDFLARE_ACCOUNT_ID` | The Account ID on the Workers & Pages overview page |
| Variable | `STAGING_URL` | The staging address, e.g. `https://tishu-staging.<your-subdomain>.workers.dev`. Add it after the first deploy prints it. Until then the smoke test is skipped. |

The workflow uses GitHub environments called `staging` and `production`, which GitHub creates on first use. To make
production wait for your approval, add yourself as a required reviewer on the `production` environment in Settings →
Environments.

## 4. Add the Worker secrets

From Step 06 on, the Worker needs `CODE_PEPPER`. Generate a separate random value for each environment:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
npx wrangler secret put CODE_PEPPER --env staging
npx wrangler secret put CODE_PEPPER --env production
```

Don't change a pepper once members have codes: changing it invalidates every unused code.

From Step 16 on, push also needs the VAPID private key. The value is the one after `VAPID_PRIVATE_KEY=` in `apps/worker/.dev.vars`, and it goes with the public
key already in `wrangler.jsonc`. Until it's set, the app works and the Allow button stays hidden:

```bash
pnpm exec wrangler secret put VAPID_PRIVATE_KEY --env staging
pnpm exec wrangler secret put VAPID_PRIVATE_KEY --env production
```

From Step 17 on, each deployed environment runs a cron trigger every 5 minutes, which sends real reminders, summaries and nudges to whoever is on that environment.

## 5. Push

```bash
git remote add origin git@github.com:<you>/tishu.git
git push -u origin main
```

Watch the Action, open the staging address, and try Quick Send there.

To deploy production: `git tag v0.1.0 && git push origin v0.1.0`.
