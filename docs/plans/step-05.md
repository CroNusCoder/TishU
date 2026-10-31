# Step 05 plan: automatic deploys to staging and production

AFK run: no GitHub repo, Cloudflare login or secrets, so nothing is pushed or deployed.

- `wrangler.jsonc`: add `env.production` with placeholder IDs, and rename the top-level Worker to `tishu-local` so a
  bare `wrangler deploy` can't create a confusing third Worker named after the product.
- `.github/workflows/deploy.yml`: push to `main` → staging, `v*` tag → production. Install, typecheck, lint, test, build,
  apply migrations, deploy.
- Tech-plan §13 also asks for a Playwright smoke test on staging, which the guide's list omits. Added as a second job that
  runs when the `STAGING_URL` variable exists.
- `docs/deploy-setup.md`: the exact resources, token permissions and secrets to create.
- Check: actionlint.
