// `pnpm landing:shots`: retakes the three screenshots on the public page (step 1.18) from the local app and its seed,
// into apps/web/public/landing/. Run it on a freshly seeded local database:
// `pnpm db:migrate && SEED_TEAM_NAME=Northstar SEED_OWNER_NAME="Meera Iyer" pnpm db:seed`.
import { spawnSync } from "node:child_process";

const result = spawnSync("pnpm", ["exec", "playwright", "test", "tests/landing-shots.spec.ts"], {
  stdio: "inherit",
  shell: process.platform === "win32",
  env: { ...process.env, LANDING_SHOTS: "1" },
});
process.exit(result.status ?? 1);
