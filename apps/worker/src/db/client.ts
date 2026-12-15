import { drizzle } from "drizzle-orm/d1";
import * as schema from "./schema";

const make = (binding: D1Database) => drizzle(binding, { schema });
export type Db = ReturnType<typeof make>;

/**
 * Gate E: inside `db.batch`, drizzle reads each row as an object keyed by column name and then takes the values in
 * order. Two selected columns with the same name (say `openings.title` and `templates.title`) collapse into one key
 * and every later field shifts by one, so a screen can show one table's value under another's name. Outside a batch
 * rows come back as arrays and this can't happen.
 *
 * The tests turn on a check (the DB_BATCH_CHECK binding) that refuses such a batch before it runs. Production skips
 * it: it costs CPU, and the tests run every batch the app has.
 */
export function batchColumnClashes(sql: string): string[] {
  const lower = sql.toLowerCase();
  if (!lower.startsWith("select ")) return [];
  // The select list runs to the first " from " outside brackets.
  let depth = 0;
  let quoted = false;
  let end = -1;
  for (let i = 7; i < sql.length; i += 1) {
    const ch = sql[i];
    if (ch === '"') quoted = !quoted;
    if (quoted) continue;
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    else if (depth === 0 && lower.startsWith(" from ", i)) {
      end = i;
      break;
    }
  }
  const list = sql.slice(7, end === -1 ? sql.length : end);
  const items: string[] = [];
  depth = 0;
  quoted = false;
  let start = 0;
  for (let i = 0; i < list.length; i += 1) {
    const ch = list[i];
    if (ch === '"') quoted = !quoted;
    if (quoted) continue;
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    else if (ch === "," && depth === 0) {
      items.push(list.slice(start, i));
      start = i + 1;
    }
  }
  items.push(list.slice(start));
  const seen = new Set<string>();
  const clashes: string[] = [];
  for (const raw of items) {
    const item = raw.trim();
    const alias = /\sas\s+"([^"]+)"$/i.exec(item);
    const column = /"([^"]+)"$/.exec(item);
    const name = alias?.[1] ?? column?.[1];
    if (name === undefined) continue;
    if (seen.has(name)) clashes.push(name);
    seen.add(name);
  }
  return clashes;
}

type Buildable = { toSQL?: () => { sql: string } };

export const getDb = (env: { DB: D1Database; DB_BATCH_CHECK?: string }): Db => {
  const db = make(env.DB);
  if (env.DB_BATCH_CHECK !== "1") return db;
  const original = db.batch.bind(db);
  const checked: typeof db.batch = (queries) => {
    for (const query of queries as unknown as readonly Buildable[]) {
      const sql = query.toSQL?.().sql;
      const clashes = sql === undefined ? [] : batchColumnClashes(sql);
      if (clashes.length > 0) {
        throw new Error(`db.batch selects two columns named ${clashes.join(", ")}: alias one`);
      }
    }
    return original(queries);
  };
  db.batch = checked;
  return db;
};
