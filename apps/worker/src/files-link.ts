import { FILE_LINK_TTL_MS } from "@tishu/shared";

/**
 * Step 2.06: file downloads come from the files hostname only, through a link the API signs after checking access.
 * The link names the file and when it stops working, signed with HMAC-SHA256 under FILES_SIGNING_KEY, so it can't
 * be made up, changed or used after it expires. It carries no cookie and no session.
 */
type LinkEnv = { FILES_ORIGIN?: string; FILES_SIGNING_KEY?: string };

const encoder = new TextEncoder();

function toBase64Url(bytes: ArrayBuffer) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function fromBase64Url(text: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
  try {
    const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

async function key(secret: string, use: "sign" | "verify") {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    [use],
  );
}

/** The files hostname and the key, or null when this environment hasn't been given them yet. */
export function filesSetup(env: LinkEnv) {
  if (!env.FILES_ORIGIN || !env.FILES_SIGNING_KEY || env.FILES_SIGNING_KEY.length < 32) return null;
  return { origin: env.FILES_ORIGIN.replace(/\/$/, ""), secret: env.FILES_SIGNING_KEY };
}

/**
 * What a link opens. A task file signs `<id>.<expiry>`, as it has since step 2.06; an export (step 5.06) signs
 * `x.<id>.<expiry>`, so a signature made for one can never open the other.
 */
type LinkKind = "file" | "export";
const PATHS: Record<LinkKind, string> = { file: "f", export: "x" };
const message = (kind: LinkKind, id: string, expiresAt: number) =>
  kind === "file" ? `${id}.${expiresAt}` : `x.${id}.${expiresAt}`;

export async function signFileLink(
  env: LinkEnv,
  fileId: string,
  now: number,
  kind: LinkKind = "file",
) {
  const setup = filesSetup(env);
  if (!setup) return null;
  const expiresAt = now + FILE_LINK_TTL_MS;
  const signature = await crypto.subtle.sign(
    "HMAC",
    await key(setup.secret, "sign"),
    encoder.encode(message(kind, fileId, expiresAt)),
  );
  return {
    url: `${setup.origin}/${PATHS[kind]}/${fileId}?e=${expiresAt}&s=${toBase64Url(signature)}`,
    expiresAt,
  };
}

/** True when the link was signed here for this file and hasn't expired. Compared in constant time by WebCrypto. */
export async function verifyFileLink(
  env: LinkEnv,
  fileId: string,
  expires: string | undefined,
  signature: string | undefined,
  now: number,
  kind: LinkKind = "file",
) {
  const setup = filesSetup(env);
  if (!setup || !expires || !signature || !/^\d{1,15}$/.test(expires)) return false;
  const expiresAt = Number(expires);
  // Also refuses a link claiming to last longer than any link this code signs.
  if (expiresAt <= now || expiresAt > now + FILE_LINK_TTL_MS) return false;
  const bytes = fromBase64Url(signature);
  if (!bytes || bytes.length !== 32) return false;
  return crypto.subtle.verify(
    "HMAC",
    await key(setup.secret, "verify"),
    bytes,
    encoder.encode(message(kind, fileId, expiresAt)),
  );
}

/** Whether a request came in on the files hostname. */
export function isFilesHost(url: URL, env: LinkEnv) {
  const setup = filesSetup(env);
  return setup !== null && url.origin === new URL(setup.origin).origin;
}
