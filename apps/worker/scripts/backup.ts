// `pnpm backup --env <staging|production|local> --output <file>`. The weekly Action runs this on production.
//
// Exports every real table, leaving out the search index, and fails if any table didn't make it. See docs/runbook.md.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  backupTarget,
  extrasToBackUp,
  LIST_EXTRAS_SQL,
  LIST_TABLES_SQL,
  type SchemaRow,
  tablesMissingFromExport,
  tablesToBackUp,
} from "./lib/backup";
import { query, wrangler } from "./lib/wrangler";

const { values } = parseArgs({
  options: { env: { type: "string" }, output: { type: "string" } },
});
const { env, output } = values;
if (!output) throw new Error("Use --output <file>.");

const { database, flags } = backupTarget(env);
const tables = tablesToBackUp(query<SchemaRow>(database, flags, LIST_TABLES_SQL));
if (!tables.includes("members")) throw new Error(`The ${env} database has no members table.`);

const exportPart = (file: string, only: "--no-data" | "--no-schema") => {
  wrangler([
    "d1",
    "export",
    database,
    ...flags,
    "--skip-confirmation",
    only,
    "--output",
    file,
    ...tables.flatMap((table) => ["--table", table]),
  ]);
  return readFileSync(file, "utf8");
};

// All the schema, then all the data. A plain export writes each table's rows straight after that table, and restoring that fails with
// "no such table": `attachments` has rows before `members` exists, and SQLite needs a foreign key's table to exist even when the check is deferred.
const dir = mkdtempSync(join(tmpdir(), "tishu-backup-"));
try {
  const schema = exportPart(join(dir, "schema.sql"), "--no-data");
  const data = exportPart(join(dir, "data.sql"), "--no-schema");
  const missing = tablesMissingFromExport(schema, tables);
  if (missing.length > 0) throw new Error(`The export is missing: ${missing.join(", ")}`);
  const extras = extrasToBackUp(
    query<{ tableName: string; sql: string }>(database, flags, LIST_EXTRAS_SQL),
    tables,
  );
  writeFileSync(output, `${schema}\n${extras}\n${data}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(`Exported ${tables.length} tables from ${env}.`);
