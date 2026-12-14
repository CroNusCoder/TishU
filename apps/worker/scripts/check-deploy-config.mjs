// Step 1.04: run before every deploy. Checks that the environment being deployed has every binding the Worker uses,
// with real IDs, so a missing resource stops the deploy with a plain message instead of failing at runtime.
// Usage: node scripts/check-deploy-config.mjs staging|production
/* global console, process, URL */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const target = process.argv[2];
if (target !== "staging" && target !== "production") {
  console.error("Say which environment to check: staging or production.");
  process.exit(2);
}

/** Strips // and /* *\/ comments and trailing commas, which wrangler.jsonc allows and JSON doesn't. */
export function parseJsonc(text) {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inString) {
      out += char;
      if (char === "\\") out += text[++i] ?? "";
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
      out += char;
    } else if (char === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (char === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i++;
    } else out += char;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

const config = parseJsonc(
  readFileSync(fileURLToPath(new URL("../wrangler.jsonc", import.meta.url)), "utf8"),
);
const env = config.env?.[target];
const problems = [];
const placeholder = (id) => !id || /^0+1?$/.test(String(id).replaceAll("-", ""));

if (!env) problems.push(`wrangler.jsonc has no env.${target} section.`);
else {
  for (const db of config.d1_databases ?? []) {
    const match = (env.d1_databases ?? []).find((d) => d.binding === db.binding);
    if (!match) problems.push(`D1 binding ${db.binding} is missing.`);
    else if (placeholder(match.database_id))
      problems.push(`D1 ${db.binding} still has a placeholder ID.`);
  }
  for (const bucket of config.r2_buckets ?? []) {
    if (!(env.r2_buckets ?? []).some((b) => b.binding === bucket.binding))
      problems.push(`R2 binding ${bucket.binding} is missing.`);
  }
  for (const kv of config.kv_namespaces ?? []) {
    const match = (env.kv_namespaces ?? []).find((k) => k.binding === kv.binding);
    if (!match) problems.push(`KV binding ${kv.binding} is missing.`);
    else if (placeholder(match.id)) problems.push(`KV ${kv.binding} still has a placeholder ID.`);
  }
  if (env.vars?.ENVIRONMENT !== target) problems.push(`vars.ENVIRONMENT should be "${target}".`);
  if (!/^https:\/\/[a-z0-9.-]+$/.test(env.vars?.FILES_ORIGIN ?? ""))
    problems.push(
      'vars.FILES_ORIGIN should be the files hostname, like "https://files.<domain>" (step 2.06).',
    );
  if (!env.observability?.enabled && !config.observability?.enabled)
    problems.push("Workers Logs (observability) is off.");
}

if (problems.length > 0) {
  console.error(`The ${target} config isn't ready to deploy:`);
  for (const problem of problems) console.error(`- ${problem}`);
  console.error("See docs/deploy-setup.md, step 1.");
  process.exit(1);
}
console.log(`The ${target} config has every binding the Worker uses.`);
