// A small Markdown reader for task details, "what done looks like" and comments.
//
// It never produces HTML. It turns text into a tree of plain objects, and the Markdown component turns that tree into
// React elements, which escape every string. Raw HTML in the source stays visible text, and a link is kept only when
// its address is http, https, mailto or a path inside the app. That is what makes it safe for anyone's writing.
//
// It reads: paragraphs, line breaks, # headings, - and 1. lists, > quotes, ``` code blocks, `code`, **bold**,
// *italic*, [links](https://…), bare https:// addresses and --- rules. Anything else stays as text.

export type Inline =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "strong"; children: Inline[] }
  | { kind: "em"; children: Inline[] }
  | { kind: "link"; href: string; external: boolean; children: Inline[] }
  | { kind: "break" };

export type Block =
  | { kind: "paragraph"; children: Inline[] }
  | { kind: "heading"; level: 1 | 2 | 3; children: Inline[] }
  | { kind: "code"; text: string }
  | { kind: "list"; ordered: boolean; start: number; items: Inline[][] }
  | { kind: "quote"; children: Block[] }
  | { kind: "rule" };

/** Deeper nesting than this is read as plain text, so no input can make the reader recurse without end. */
const MAX_DEPTH = 6;

/**
 * The address to link to, or `null` when it isn't safe to follow. Browsers ignore tabs, newlines and other control
 * characters inside a scheme ("java\tscript:"), so they are taken out before the check, and the cleaned address is the
 * one used.
 */
export function safeHref(raw: string): { href: string; external: boolean } | null {
  // eslint-disable-next-line no-control-regex
  const href = raw.replace(/[\u0000-\u0020\u007f-\u009f]/g, "");
  if (href === "") return null;
  // A path in the app, but not "//host", which browsers read as another site.
  if (href.startsWith("/") && !href.startsWith("//") && !href.startsWith("/\\")) {
    return { href, external: false };
  }
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol === "http:" || url.protocol === "https:") {
    return url.hostname ? { href: url.href, external: true } : null;
  }
  if (url.protocol === "mailto:") return { href: url.href, external: true };
  return null;
}

const PUNCTUATION = "\\`*_{}[]()#+-.!>~|\"'";
const isWordChar = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}]/u.test(char);
const isSpace = (char: string | undefined) => char === undefined || /\s/.test(char);

/** The ")" that ends a link's address, allowing balanced brackets inside it as in `(a_(b))`. */
function closingParen(source: string, from: number) {
  let depth = 0;
  for (let i = from; i < source.length; i += 1) {
    const char = source[i];
    if (char === "\n") return -1;
    if (char === "(") depth += 1;
    else if (char === ")") {
      if (depth === 0) return i;
      depth -= 1;
    }
  }
  return -1;
}

/** Reads one paragraph's worth of text. */
export function parseInline(source: string, depth = 0, inLink = false): Inline[] {
  if (depth >= MAX_DEPTH) return source ? [{ kind: "text", text: source }] : [];
  const out: Inline[] = [];
  let text = "";
  const flush = () => {
    if (text) out.push({ kind: "text", text });
    text = "";
  };
  // Where each closing marker was last found, so text full of unmatched markers is read in one pass, not n².
  const found = new Map<string, { from: number; at: number }>();
  const next = (marker: string, from: number) => {
    const memo = found.get(marker);
    if (memo && memo.from <= from && (memo.at === -1 || memo.at >= from)) return memo.at;
    const at = source.indexOf(marker, from);
    found.set(marker, { from, at });
    return at;
  };

  let i = 0;
  while (i < source.length) {
    const char = source[i] as string;

    if (char === "\\" && i + 1 < source.length && PUNCTUATION.includes(source[i + 1] as string)) {
      text += source[i + 1];
      i += 2;
      continue;
    }

    if (char === "\n") {
      flush();
      out.push({ kind: "break" });
      i += 1;
      continue;
    }

    if (char === "`") {
      let run = 1;
      while (source[i + run] === "`") run += 1;
      const marker = "`".repeat(run);
      const end = next(marker, i + run);
      if (end !== -1) {
        flush();
        out.push({ kind: "code", text: source.slice(i + run, end) });
        i = end + run;
        continue;
      }
      text += marker;
      i += run;
      continue;
    }

    if ((char === "*" || char === "_") && source[i + 1] === char) {
      const marker = char + char;
      const opensWord = char === "*" || !isWordChar(source[i - 1]);
      const end = opensWord && !isSpace(source[i + 2]) ? next(marker, i + 2) : -1;
      if (end > i + 2 && !isSpace(source[end - 1])) {
        flush();
        out.push({
          kind: "strong",
          children: parseInline(source.slice(i + 2, end), depth + 1, inLink),
        });
        i = end + 2;
        continue;
      }
      text += marker;
      i += 2;
      continue;
    }

    if (char === "*" || char === "_") {
      // snake_case_names stay as they are.
      const opensWord = char === "*" || !isWordChar(source[i - 1]);
      const end = opensWord && !isSpace(source[i + 1]) ? next(char, i + 1) : -1;
      if (
        end > i + 1 &&
        !isSpace(source[end - 1]) &&
        source[end + 1] !== char &&
        (char === "*" || !isWordChar(source[end + 1]))
      ) {
        flush();
        out.push({
          kind: "em",
          children: parseInline(source.slice(i + 1, end), depth + 1, inLink),
        });
        i = end + 1;
        continue;
      }
      text += char;
      i += 1;
      continue;
    }

    if (char === "[" && !inLink) {
      const close = next("](", i + 1);
      const end = close === -1 ? -1 : closingParen(source, close + 2);
      const label = close === -1 ? "" : source.slice(i + 1, close);
      if (end !== -1 && label !== "" && !label.includes("[") && !label.includes("\n")) {
        const target = source.slice(close + 2, end).trim();
        const safe = safeHref(target);
        const children = parseInline(label, depth + 1, true);
        flush();
        if (safe) out.push({ kind: "link", ...safe, children });
        else out.push(...children);
        i = end + 1;
        continue;
      }
    }

    if (
      !inLink &&
      (char === "h" || char === "H") &&
      !isWordChar(source[i - 1]) &&
      /^https?:\/\//i.test(source.slice(i, i + 8))
    ) {
      let end = i;
      while (end < source.length && !/[\s<>"]/.test(source[end] as string)) end += 1;
      // A full stop or bracket after an address usually belongs to the sentence.
      while (end > i && /[.,;:!?)\]'*_]/.test(source[end - 1] as string)) end -= 1;
      const address = source.slice(i, end);
      const safe = safeHref(address);
      if (safe) {
        flush();
        out.push({ kind: "link", ...safe, children: [{ kind: "text", text: address }] });
        i = end;
        continue;
      }
    }

    text += char;
    i += 1;
  }
  flush();
  return out;
}

const FENCE = /^ {0,3}(```|~~~)/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t#]*$/;
const BULLET = /^ {0,3}[-*+][ \t]+(.*)$/;
const NUMBERED = /^ {0,3}(\d{1,9})[.)][ \t]+(.*)$/;
const QUOTE = /^ {0,3}>[ ]?(.*)$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const blank = (line: string) => line.trim() === "";
const startsBlock = (line: string) =>
  FENCE.test(line) ||
  HEADING.test(line) ||
  BULLET.test(line) ||
  NUMBERED.test(line) ||
  QUOTE.test(line) ||
  RULE.test(line);

/** Reads a whole piece of writing. */
export function parseMarkdown(source: string, depth = 0): Block[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] as string;
    if (blank(line)) {
      i += 1;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] as string).trimStart().startsWith(fence[1] as string)) {
        body.push(lines[i] as string);
        i += 1;
      }
      i += 1;
      blocks.push({ kind: "code", text: body.join("\n") });
      continue;
    }

    if (RULE.test(line)) {
      blocks.push({ kind: "rule" });
      i += 1;
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      const level = Math.min(heading[1]?.length ?? 1, 3) as 1 | 2 | 3;
      blocks.push({ kind: "heading", level, children: parseInline(heading[2] ?? "", depth) });
      i += 1;
      continue;
    }

    if (QUOTE.test(line) && depth < MAX_DEPTH) {
      const body: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i] as string)) {
        body.push(QUOTE.exec(lines[i] as string)?.[1] ?? "");
        i += 1;
      }
      blocks.push({ kind: "quote", children: parseMarkdown(body.join("\n"), depth + 1) });
      continue;
    }

    const ordered = NUMBERED.test(line);
    if (ordered || BULLET.test(line)) {
      const pattern = ordered ? NUMBERED : BULLET;
      const items: string[] = [];
      const start = ordered ? Number(NUMBERED.exec(line)?.[1] ?? 1) : 1;
      while (i < lines.length) {
        const current = lines[i] as string;
        const item = pattern.exec(current);
        if (item) {
          items.push((ordered ? item[2] : item[1]) ?? "");
        } else if (!blank(current) && /^\s{2,}/.test(current) && items.length > 0) {
          // An indented line carries on the item above it.
          items[items.length - 1] += `\n${current.trim()}`;
        } else {
          break;
        }
        i += 1;
      }
      blocks.push({
        kind: "list",
        ordered,
        start,
        items: items.map((item) => parseInline(item, depth)),
      });
      continue;
    }

    const body: string[] = [line];
    i += 1;
    while (i < lines.length && !blank(lines[i] as string) && !startsBlock(lines[i] as string)) {
      body.push(lines[i] as string);
      i += 1;
    }
    blocks.push({ kind: "paragraph", children: parseInline(body.join("\n"), depth) });
  }
  return blocks;
}
