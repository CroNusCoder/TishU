import { describe, expect, it } from "vitest";
import generated from "../../web/src/generated/what-we-store.json";
import { STORE_NOTES } from "../src/data/store-notes";
import { buildWhatWeStore, schemaTables } from "../src/data/what-we-store";

// Step 5.06: the "What we store" page is generated from the real schema, so it can't quietly fall behind.
describe("what we store", () => {
  it("has a note for every table in the schema, and none for a table that isn't there", () => {
    const tables = schemaTables().map((t) => t.table);
    expect(tables.filter((table) => !(table in STORE_NOTES))).toEqual([]);
    expect(Object.keys(STORE_NOTES).filter((table) => !tables.includes(table))).toEqual([]);
  });

  it("is up to date: run `pnpm --filter @tishu/worker what-we-store` after changing the schema", () => {
    expect(generated).toEqual(buildWhatWeStore());
  });

  it("says something for every table", () => {
    for (const row of buildWhatWeStore().tables) {
      expect(row.what.length, row.table).toBeGreaterThan(10);
      expect(row.kept.length, row.table).toBeGreaterThan(5);
    }
  });
});
