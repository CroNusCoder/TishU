import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "@/components/Markdown";
import { parseInline, parseMarkdown, safeHref } from "./markdown";

const html = (source: string) => renderToStaticMarkup(createElement(Markdown, { source }));

/** Every href the rendered markup links to. */
const hrefs = (markup: string) => [...markup.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);

describe("Markdown never runs what people write (step 1.11)", () => {
  const attacks = [
    "<script>alert(1)</script>",
    '<img src=x onerror="alert(1)">',
    "<svg onload=alert(1)>",
    '<a href="javascript:alert(1)">x</a>',
    "[click](javascript:alert(1))",
    "[click](JaVaScRiPt:alert(1))",
    "[click](java\tscript:alert(1))",
    "[click](java\nscript:alert(1))",
    "[click]( javascript:alert(1))",
    "[click](&#106;avascript:alert(1))",
    "[click](data:text/html,<script>alert(1)</script>)",
    "[click](vbscript:msgbox(1))",
    "[click](//evil.example/x)",
    "[click](/\\evil.example/x)",
    '[x](https://ok.example/" onmouseover="alert(1))',
    "```\n<script>alert(1)</script>\n```",
    "`<img src=x onerror=alert(1)>`",
    "**<script>alert(1)</script>**",
    "> <iframe src=javascript:alert(1)>",
  ];

  it.each(attacks)("keeps %j as text", (source) => {
    const markup = html(source);
    expect(markup).not.toMatch(/<script|<img|<svg|<iframe/i);
    // Only real tags have a "<" in the markup: typed ones come out as "&lt;".
    expect(markup).not.toMatch(/<[^>]*\son[a-z]+=/i);
    for (const href of hrefs(markup)) {
      expect(href).toMatch(/^(https?:\/\/|mailto:|\/(?![/\\]))/);
    }
  });

  it("shows the typed tags as visible text", () => {
    expect(html("<script>alert(1)</script>")).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("drops the link but keeps its words when the address isn't safe", () => {
    expect(html("[click](javascript:alert(1))")).toBe(
      '<div class="markdown flex flex-col gap-2 break-words"><p><span>click</span></p></div>',
    );
  });

  it("safeHref accepts web, mail and in-app addresses only", () => {
    expect(safeHref("https://example.com/a?b=1")).toEqual({
      href: "https://example.com/a?b=1",
      external: true,
    });
    expect(safeHref("mailto:a@example.com")?.external).toBe(true);
    expect(safeHref("/tasks/KOV-1")).toEqual({ href: "/tasks/KOV-1", external: false });
    for (const bad of [
      "javascript:x",
      "data:x",
      "file:///etc",
      "//evil",
      "https://",
      "ftp://x",
      "",
    ]) {
      expect(safeHref(bad)).toBeNull();
    }
  });

  it("opens outside links in a new tab without handing over the page", () => {
    expect(html("see https://example.com.")).toContain(
      '<a href="https://example.com/" class="text-link underline underline-offset-2" target="_blank" rel="noopener noreferrer nofollow ugc">',
    );
  });
});

describe("Markdown reads the usual marks", () => {
  it("reads blocks", () => {
    const blocks = parseMarkdown(
      "# Goal\nShip it.\n\n- one\n- two\n  more\n\n3. three\n4. four\n\n> quoted\n\n---\n\n```\ncode *here*\n```",
    );
    expect(blocks.map((b) => b.kind)).toEqual([
      "heading",
      "paragraph",
      "list",
      "list",
      "quote",
      "rule",
      "code",
    ]);
    expect(blocks[3]).toMatchObject({ ordered: true, start: 3 });
    expect(blocks[6]).toEqual({ kind: "code", text: "code *here*" });
  });

  it("reads inline marks, and leaves snake_case and lone stars alone", () => {
    expect(parseInline("**bold** and *it* and `x*y*`")).toEqual([
      { kind: "strong", children: [{ kind: "text", text: "bold" }] },
      { kind: "text", text: " and " },
      { kind: "em", children: [{ kind: "text", text: "it" }] },
      { kind: "text", text: " and " },
      { kind: "code", text: "x*y*" },
    ]);
    expect(parseInline("user_id_here and 2 * 3 * 4")).toEqual([
      { kind: "text", text: "user_id_here and 2 * 3 * 4" },
    ]);
    expect(parseInline("\\*not em\\*")).toEqual([{ kind: "text", text: "*not em*" }]);
  });

  it("keeps line breaks inside a paragraph", () => {
    expect(html("one\ntwo")).toContain("<span>one</span><br/><span>two</span>");
  });

  it("reads a long run of unmatched marks quickly", () => {
    const started = performance.now();
    parseMarkdown("*_`[".repeat(2500));
    parseMarkdown("> ".repeat(5000) + "deep");
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
