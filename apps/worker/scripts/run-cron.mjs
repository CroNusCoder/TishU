// Runs the cron once against `pnpm dev`, so reminders can be tried without waiting. Local only: `wrangler dev --test-scheduled`
// is what makes this address exist, and it doesn't exist on staging or production.
/* global console, fetch, process */
const res = await fetch("http://localhost:8787/__scheduled?cron=*/5+*+*+*+*");
console.log(res.ok ? "Cron ran." : `Cron failed: ${res.status}. Is pnpm dev running?`);
process.exit(res.ok ? 0 : 1);
