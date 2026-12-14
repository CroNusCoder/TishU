import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// Step 1.03a: primary buttons use the near-black `button` token; the brand blue (`primary`) is kept for
// links, focus rings and status only. Colours live in packages/tokens and nowhere else.

const root = new URL("..", import.meta.url).pathname;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(tsx?|css)$/.test(name) && !name.endsWith(".test.ts") && name !== "routeTree.gen.ts"
      ? [path]
      : [];
  });
}

const files = sources(root).map((path) => ({
  path: relative(root, path),
  lines: readFileSync(path, "utf8").split("\n"),
}));

// Where the brand blue fills something that is not a primary button: a chosen chip and the unread dot.
const BRAND_FILLS = new Set([
  "components/Notifications.tsx:unread dot",
  "components/TaskForm.tsx:chosen assignee chip",
  "components/PromptDetail.tsx:current version chip",
  "components/GuideDetail.tsx:current version chip",
]);

describe("primary buttons", () => {
  it("use the button token, with the brand colour only on chips and status dots", () => {
    const uses = files.flatMap(({ path, lines }) =>
      lines.filter((line) => /\bbg-primary\b/.test(line)).map(() => path),
    );
    expect(uses.sort()).toEqual(
      [...BRAND_FILLS].map((entry) => entry.slice(0, entry.indexOf(":"))).sort(),
    );
  });

  it("pair the button fill with its own text colour", () => {
    for (const { path, lines } of files) {
      for (const line of lines) {
        if (/(?<![:\w-])bg-button(?![-\w])/.test(line)) {
          expect(`${path}: ${line.trim()}`).toMatch(/text-button-foreground/);
        }
      }
    }
  });
});

describe("colours", () => {
  it("are never written as hex literals outside packages/tokens", () => {
    const hex = files.flatMap(({ path, lines }) =>
      lines
        .map((line, index) => ({ line, index }))
        .filter(({ line }) =>
          /(?<![&\w])#[0-9a-fA-F]{6}\b|(?<![&\w])#[0-9a-fA-F]{3}\b(?!-)/.test(line),
        )
        .filter(({ line }) => !/href=|to=|id=|#main/.test(line))
        .map(({ index }) => `${path}:${index + 1}`),
    );
    expect(hex).toEqual([]);
  });
});
