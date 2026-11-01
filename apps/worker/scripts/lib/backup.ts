// `d1 export` refuses a database holding a virtual table, and search is one. The index can be rebuilt from the real tables,
// so a backup leaves it out and a restore makes it again.

export type SchemaRow = { name: string; sql: string | null };

export const LIST_TABLES_SQL = "SELECT name, sql FROM sqlite_master WHERE type = 'table'";

const FTS5_SHADOW_TABLES = ["data", "idx", "content", "docsize", "config"];

/** Every real table. It's worked out on each run, so a table added later can't be silently left out of the backups. */
export function tablesToBackUp(rows: SchemaRow[]) {
  const left = new Set(
    rows
      .filter((row) => row.sql?.toUpperCase().startsWith("CREATE VIRTUAL TABLE"))
      .flatMap(({ name }) => [name, ...FTS5_SHADOW_TABLES.map((shadow) => `${name}_${shadow}`)]),
  );
  return rows
    .map((row) => row.name)
    .filter((name) => !left.has(name) && !name.startsWith("sqlite_") && !name.startsWith("_cf_"))
    .sort();
}

export const LIST_EXTRAS_SQL =
  "SELECT tbl_name AS tableName, sql FROM sqlite_master WHERE type IN ('index', 'trigger') AND sql IS NOT NULL";

/** `d1 export --table` drops every index and trigger. Losing them would lose the unique rules too, so a backup writes them itself. */
export function extrasToBackUp(rows: { tableName: string; sql: string }[], tables: string[]) {
  return rows
    .filter((row) => tables.includes(row.tableName))
    .map((row) => `${row.sql};`)
    .sort()
    .join("\n");
}

/** A backup that lost a table is worse than a failed one, as nobody finds out until the restore. */
export function tablesMissingFromExport(sql: string, tables: string[]) {
  return tables.filter(
    (table) => !new RegExp(`CREATE TABLE (IF NOT EXISTS )?["\`]?${table}["\`]?[\\s(]`).test(sql),
  );
}

export type D1Target = { database: string; flags: string[] };

/** The Action only ever passes production; a person can try it on staging or their own machine. */
export function backupTarget(env: string | undefined): D1Target {
  if (env === "local") return { database: "DB", flags: ["--local"] };
  if (env === "staging" || env === "production") {
    return { database: "DB", flags: ["--env", env, "--remote"] };
  }
  throw new Error("Use --env staging, --env production or --env local.");
}
