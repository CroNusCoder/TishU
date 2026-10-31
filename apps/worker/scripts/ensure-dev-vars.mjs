// Creates the local-only secrets file on first run. It is gitignored, and its values are never printed.
/* global console */
import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const path = fileURLToPath(import.meta.resolve("../.dev.vars"));
if (!existsSync(path)) {
  writeFileSync(path, `CODE_PEPPER=${randomBytes(32).toString("base64")}\n`);
  console.log("Created apps/worker/.dev.vars with a new local CODE_PEPPER.");
}
