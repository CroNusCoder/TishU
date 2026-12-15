import { type AnyColumn, type SQL, sql } from "drizzle-orm";

// Step 5.09: SQLite has no statistics on D1, so it picks indexes by rule of thumb, and for a lookup by a list of ids it
// often prefers an index on the team, then walks everything the team ever wrote. A unary plus keeps a filter as a
// filter: SQLite checks it on each row but can't use it to choose an index. docs/scale.md.

/** `column = teamId`, checked on every row but never used to pick an index. */
export const sameTeam = (column: SQL | AnyColumn, teamId: string) => sql`+${column} = ${teamId}`;

/** `column IN (ids)`, checked on every row but never used to pick an index. */
export const filterIn = (column: SQL | AnyColumn, ids: string[]) =>
  sql`+${column} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`;
