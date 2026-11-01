import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Runs Wrangler's own file with Node, not through a shell, so SQL and paths reach it untouched on Windows and Linux alike.
const WRANGLER = fileURLToPath(
  new URL("../../node_modules/wrangler/bin/wrangler.js", import.meta.url),
);

export const wrangler = (args: string[]) =>
  execFileSync(process.execPath, [WRANGLER, ...args], {
    encoding: "utf8",
    stdio: ["inherit", "pipe", "inherit"],
  });

export function query<T>(database: string, flags: string[], sql: string): T[] {
  const output = JSON.parse(
    wrangler(["d1", "execute", database, ...flags, "--json", "--command", sql]),
  ) as { results: T[] }[];
  return output[0]?.results ?? [];
}
