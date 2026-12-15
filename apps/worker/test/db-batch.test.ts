import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { batchColumnClashes, getDb } from "../src/db/client";
import { openings, templates } from "../src/db/schema";

// Gate E: inside db.batch, drizzle maps rows by column name, so two selected columns with one name shift every later
// field. The tests refuse such a batch (src/db/client.ts); these check the check itself.

describe("the batch column check", () => {
  it("finds two selected columns with one name, and accepts aliases", () => {
    expect(
      batchColumnClashes(
        'select "openings"."id", "openings"."title", "templates"."title" from "openings" left join "templates" on 1',
      ),
    ).toEqual(["title"]);
    expect(
      batchColumnClashes(
        'select "openings"."title", "templates"."title" as "trial_template_title" from "openings"',
      ),
    ).toEqual([]);
    expect(
      batchColumnClashes(
        'select "a"."id", (select count(*) from "b" where "b"."id" = "a"."id") as "n" from "a"',
      ),
    ).toEqual([]);
    expect(batchColumnClashes('update "a" set "x" = 1')).toEqual([]);
  });

  it("is on in the tests and refuses such a batch before it runs", async () => {
    expect((env as unknown as { DB_BATCH_CHECK?: string }).DB_BATCH_CHECK).toBe("1");
    const db = getDb(env as unknown as { DB: D1Database; DB_BATCH_CHECK?: string });
    const clash = db
      .select({ opening: openings, title: templates.title })
      .from(openings)
      .leftJoin(templates, eq(templates.id, openings.trialTemplateId));
    expect(() => db.batch([clash])).toThrow(/two columns named title/);
  });
});
