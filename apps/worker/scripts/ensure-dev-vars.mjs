// Creates the local-only secrets file on first run, and adds any local secret it's missing. It is gitignored, and
// its values are never printed.
/* global console */
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const path = fileURLToPath(import.meta.resolve("../.dev.vars"));
const current = existsSync(path) ? readFileSync(path, "utf8") : "";
const has = (name) => new RegExp(`^${name}=`, "m").test(current);
const lines = [];

// With no Google client of your own, sign-in uses a local stand-in for Google that accepts any address. It only works
// with ENVIRONMENT=local. Put a real Google client's id and secret here to sign in with Google itself (docs/deploy-setup.md).
if (!has("GOOGLE_CLIENT_ID")) {
  lines.push("GOOGLE_CLIENT_ID=fake");
  lines.push("GOOGLE_CLIENT_SECRET=fake");
}

// Step 5.03: the same for Microsoft. A local stand-in picks a personal or an unverified work account.
if (!has("MICROSOFT_CLIENT_ID")) {
  lines.push("MICROSOFT_CLIENT_ID=fake");
  lines.push("MICROSOFT_CLIENT_SECRET=fake");
}

// A fresh VAPID pair for this machine, so push works locally and in CI's end-to-end tests. Both halves go here, since
// .dev.vars overrides the public key in wrangler.jsonc. Staging and production use their own keys (docs/deploy-setup.md).
if (!has("VAPID_PRIVATE_KEY")) {
  const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const publicKey = pair.publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-65)
    .toString("base64url");
  lines.push(`VAPID_PUBLIC_KEY=${publicKey}`);
  lines.push(`VAPID_PRIVATE_KEY=${pair.privateKey.export({ format: "jwk" }).d}`);
}

// Signs the short-lived download links for the files hostname (step 2.06).
if (!has("FILES_SIGNING_KEY")) {
  lines.push(`FILES_SIGNING_KEY=${randomBytes(32).toString("base64url")}`);
}

// Step 5.07: the operator console locally, for the address the local Google stand-in signs in as.
if (!has("OPERATOR_EMAILS")) {
  lines.push("OPERATOR_EMAILS=operator@tishu.local");
}

if (lines.length > 0) {
  const gap = current === "" || current.endsWith("\n") ? "" : "\n";
  appendFileSync(path, `${gap}${lines.join("\n")}\n`);
  console.log(
    `apps/worker/.dev.vars: added ${lines.map((line) => line.split("=")[0]).join(", ")}.`,
  );
}
