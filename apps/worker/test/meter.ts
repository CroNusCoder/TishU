import { env } from "cloudflare:workers";
import { expect } from "vitest";
import app from "../src/index";
import { signIn } from "./helpers";

// Runs the real handlers against a D1 binding that adds up `meta.rows_read`, the number the free plan's limit counts, and
// `meta.rows_written` for the cron's writes (step 3.07).

type Stmt = D1PreparedStatement;

export function meter(real: D1Database) {
  const totals = { rows: 0, written: 0, statements: 0 };
  const breakdown: number[] = [];
  // Each statement's SQL and the rows it read, so a test can say which query is the expensive one (step 5.09).
  const queries: { sql: string; rows: number }[] = [];
  const originals = new WeakMap<object, Stmt>();
  const sqlOf = new WeakMap<object, string>();
  const add = (meta: D1Meta | undefined, sql = "") => {
    totals.rows += meta?.rows_read ?? 0;
    totals.written += meta?.rows_written ?? 0;
    totals.statements += 1;
    breakdown.push(meta?.rows_read ?? 0);
    queries.push({ sql, rows: meta?.rows_read ?? 0 });
  };

  const wrap = (statement: Stmt, sql: string): Stmt => {
    const proxy = new Proxy(statement, {
      get(target, prop) {
        if (prop === "bind") {
          return (...args: unknown[]) => wrap(target.bind(...args), sql);
        }
        if (prop === "all" || prop === "run") {
          return async () => {
            const result = await target.all();
            add(result.meta, sql);
            return result;
          };
        }
        if (prop === "raw") {
          // raw() returns no meta, so run it once more just to read the count.
          return async (options: { columnNames?: boolean }) => {
            add((await target.all()).meta, sql);
            return options?.columnNames ? target.raw({ columnNames: true }) : target.raw();
          };
        }
        const value: unknown = Reflect.get(target, prop);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    originals.set(proxy, statement);
    sqlOf.set(proxy, sql);
    return proxy;
  };

  const database = new Proxy(real, {
    get(target, prop) {
      if (prop === "prepare") return (query: string) => wrap(target.prepare(query), query);
      if (prop === "batch") {
        return async (statements: Stmt[]) => {
          const results = await target.batch(statements.map((s) => originals.get(s) ?? s));
          results.forEach((result, i) =>
            add(result.meta, sqlOf.get(statements[i] as object) ?? ""),
          );
          return results;
        };
      }
      const value: unknown = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { database, totals: Object.assign(totals, { breakdown, queries }) };
}

/** Calls each path as this member, in order, and adds up the rows D1 read. */
export async function measure(memberId: string, paths: string[]) {
  const session = await signIn(memberId);

  const { database, totals } = meter(env.DB);
  const meteredEnv = { ...env, DB: database } as typeof env;
  const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined };
  for (const path of paths) {
    const res = await app.fetch(
      new Request(`https://tishu.test${path}`, {
        headers: { authorization: `Bearer ${session.token}` },
      }),
      meteredEnv,
      ctx as unknown as ExecutionContext,
    );
    expect(res.status, path).toBe(200);
  }
  return totals;
}
