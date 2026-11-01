// `pnpm restore-backup --database <name> --remote --file <export.sql>`. See docs/runbook.md.
//
// Loads an export into an EMPTY database, then rebuilds the search index. The export says migration 0004 has run but holds no
// index, so `migrations apply` would never make one.
import { parseArgs } from "node:util";
import { SEARCH_BACKFILL, SEARCH_INDEX_TABLE } from "../src/db/search-backfill";
import { query, wrangler } from "./lib/wrangler";

const { values } = parseArgs({
  options: {
    database: { type: "string" },
    file: { type: "string" },
    remote: { type: "boolean", default: false },
    local: { type: "boolean", default: false },
    "persist-to": { type: "string" },
  },
});
const { database, file, remote, local, "persist-to": persistTo } = values;
if (!database || !file || remote === local) {
  throw new Error("Use --database <name> --file <export.sql> and one of --remote or --local.");
}

const flags = remote
  ? ["--remote"]
  : ["--local", ...(persistTo ? ["--persist-to", persistTo] : [])];
const count = (table: string) =>
  query<{ n: number }>(database, flags, `SELECT COUNT(*) AS n FROM ${table}`)[0]?.n;

// Inserting over live data would fail halfway, and aiming this at the wrong database must do nothing at all.
const [existing] = query<{ n: number }>(
  database,
  flags,
  "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
);
if (existing?.n !== 0) throw new Error(`${database} isn't empty, so nothing was restored.`);

wrangler(["d1", "execute", database, ...flags, "--yes", "--file", file]);
for (const statement of [SEARCH_INDEX_TABLE, ...SEARCH_BACKFILL]) {
  wrangler(["d1", "execute", database, ...flags, "--yes", "--command", statement]);
}

for (const table of ["teams", "members", "projects", "tasks", "comments", "search_index"]) {
  console.log(`${table}: ${count(table)}`);
}
