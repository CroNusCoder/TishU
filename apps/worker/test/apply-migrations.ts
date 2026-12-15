import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

// Step 5.02: email is on in tests, against https://resend.test (vitest.config.ts). Nothing answers there, so by default
// every send is accepted here. Tests about email replace this with their own `vi.spyOn(globalThis, "fetch")`.
const realFetch = globalThis.fetch;
let sent = 0;
globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
  const url = input instanceof Request ? input.url : String(input);
  if (url.startsWith("https://resend.test/")) {
    sent += 1;
    return Promise.resolve(Response.json({ id: `stand-in-${sent}` }));
  }
  return realFetch(input, init);
};
