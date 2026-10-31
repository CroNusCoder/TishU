// 31 letters and digits with no look-alikes: no 0/O, 1/I/L.
export const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

// 248 is the largest multiple of 31 under 256; rejecting bytes above it avoids modulo bias.
const UNBIASED_LIMIT = 248;

/** `fillRandom` is `crypto.getRandomValues`, passed in so this package stays platform-free. */
export function randomCode(
  length: number,
  fillRandom: (buffer: Uint8Array<ArrayBuffer>) => void,
): string {
  const buffer = new Uint8Array(1);
  let code = "";
  while (code.length < length) {
    fillRandom(buffer);
    const byte = buffer[0] ?? UNBIASED_LIMIT;
    if (byte < UNBIASED_LIMIT) code += CODE_ALPHABET.charAt(byte % CODE_ALPHABET.length);
  }
  return code;
}

export const MEMBER_CODE_LENGTH = 8;

/** `MGH729XK` becomes `MGH7-29XK`. */
export function formatMemberCode(code: string) {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/** Accepts what people type: any case, with or without the dash. Returns `null` if it can't be a code. */
export function normalizeMemberCode(input: string) {
  const code = input.toUpperCase().replace(/[\s-]/g, "");
  if (code.length !== MEMBER_CODE_LENGTH) return null;
  return [...code].every((c) => CODE_ALPHABET.includes(c)) ? code : null;
}

export function normalizeTeamCode(input: string) {
  return input.trim().toUpperCase();
}

/** `Kovaan` and `4821` become `KOVAAN-4821`. */
export function formatTeamCode(teamName: string, digits: string) {
  const name = teamName
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 12);
  return `${name || "TEAM"}-${digits}`;
}
