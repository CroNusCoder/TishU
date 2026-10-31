export type Mentionable = { id: string; name: string };
export type MentionSegment = { text: string; memberId?: string };

const isWordChar = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}_]/u.test(char);

/** Full names always match. A first name matches only if nobody else in the list shares it. */
function candidates(people: Mentionable[]) {
  const firstNames = new Map<string, number>();
  for (const person of people) {
    const first = person.name.split(/\s+/)[0]?.toLowerCase() ?? "";
    firstNames.set(first, (firstNames.get(first) ?? 0) + 1);
  }
  const list: { label: string; id: string }[] = [];
  for (const person of people) {
    list.push({ label: person.name.toLowerCase(), id: person.id });
    const first = person.name.split(/\s+/)[0]?.toLowerCase() ?? "";
    if (first !== person.name.toLowerCase() && firstNames.get(first) === 1) {
      list.push({ label: first, id: person.id });
    }
  }
  // Longest first, so "@Sai Kiran" isn't read as "@Sai" when both exist.
  return list.sort((a, b) => b.label.length - a.label.length);
}

/**
 * Splits a comment into plain text and @mentions of the people given. The result is text only: clients render it as
 * text, so a comment can never become markup.
 */
export function parseMentions(body: string, people: Mentionable[]): MentionSegment[] {
  const list = candidates(people);
  const lower = body.toLowerCase();
  const segments: MentionSegment[] = [];
  let plainFrom = 0;
  let index = body.indexOf("@");

  while (index !== -1) {
    const start = index;
    // "a@b.com" is an address, not a mention.
    const found = isWordChar(body[start - 1])
      ? undefined
      : list.find(
          ({ label }) =>
            lower.startsWith(label, start + 1) && !isWordChar(body[start + 1 + label.length]),
        );
    if (found) {
      if (start > plainFrom) segments.push({ text: body.slice(plainFrom, start) });
      const end = start + 1 + found.label.length;
      segments.push({ text: body.slice(start, end), memberId: found.id });
      plainFrom = end;
      index = body.indexOf("@", end);
    } else {
      index = body.indexOf("@", start + 1);
    }
  }
  if (plainFrom < body.length) segments.push({ text: body.slice(plainFrom) });
  return segments;
}

export function findMentionIds(body: string, people: Mentionable[]) {
  const ids = parseMentions(body, people).flatMap((s) => (s.memberId ? [s.memberId] : []));
  return [...new Set(ids)];
}
