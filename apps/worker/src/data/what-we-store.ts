import type { StoredTable, WhatWeStore } from "@tishu/shared";
import { getTableConfig, SQLiteTable } from "drizzle-orm/sqlite-core";
import * as schema from "../db/schema";
import { EXTRA_STORE_NOTES, STORE_GROUPS, STORE_NOTES } from "./store-notes";

/** Columns every table has, which say nothing to a reader. */
const PLUMBING = new Set(["id", "team_id"]);

/** Every table in the schema, as a name and its columns. */
export function schemaTables(): { table: string; fields: string[] }[] {
  return (Object.values(schema) as unknown[])
    .filter((value): value is SQLiteTable => value instanceof SQLiteTable)
    .map((value) => {
      const config = getTableConfig(value);
      return {
        table: config.name,
        fields: config.columns.map((column) => column.name).filter((name) => !PLUMBING.has(name)),
      };
    });
}

/**
 * Step 5.06: the "What we store" page's content, built from the real schema and the notes. Grouped, then by table
 * name, so the generated file only changes when the schema or a note does.
 */
export function buildWhatWeStore(): WhatWeStore {
  const tables: StoredTable[] = schemaTables().flatMap(({ table, fields }) => {
    const note = STORE_NOTES[table];
    return note ? [{ group: note.group, table, what: note.what, kept: note.kept, fields }] : [];
  });
  for (const [table, note] of Object.entries(EXTRA_STORE_NOTES)) {
    tables.push({
      group: note.group,
      table,
      what: note.what,
      kept: note.kept,
      fields: note.fields,
    });
  }
  const order = (group: string) => STORE_GROUPS.indexOf(group as (typeof STORE_GROUPS)[number]);
  tables.sort((a, b) => order(a.group) - order(b.group) || a.table.localeCompare(b.table));
  return { tables };
}

/** The generated file's text: what the web app imports. */
export const whatWeStoreFile = () => `${JSON.stringify(buildWhatWeStore(), null, 2)}\n`;
