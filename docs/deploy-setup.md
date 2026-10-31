# Deploy setup

Everything here needs your accounts. The workflow is `.github/workflows/deploy.yml`:
a push to `main` deploys staging, and a `v*` tag deploys production.

## 1. Create the Cloudflare resources

In `apps/worker`:

```bash
npx wrangler login

npx wrangler d1 create tishu-staging
npx wrangler r2 bucket create tishu-staging-files
npx wrangler kv namespace create tishu-staging-clips

npx wrangler d1 create tishu-production
npx wrangler r2 bucket create tishu-production-files
npx wrangler kv namespace create tishu-production-clips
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

## 5. Push

```bash
git remote add origin git@github.com:<you>/tishu.git
git push -u origin main
```

Watch the Action, open the staging address, and try Quick Send there.

To deploy production: `git tag v0.1.0 && git push origin v0.1.0`.
