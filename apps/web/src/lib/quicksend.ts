import {
  CLIP_CODE_LENGTH,
  CODE_ALPHABET,
  getClipResponseSchema,
  type PutClipRequest,
  randomCode,
} from "@tishu/shared";

// Same scheme as docs/quick-send-worker.js. Changing any value here breaks clips in flight.
const ID_PREFIX = "tishu-id:";
const KEY_SALT = "tishu-key-v1";
const PBKDF2_ITERATIONS = 200_000;
const IV_BYTES = 12;

const encoder = new TextEncoder();

export const newCode = () =>
  randomCode(CLIP_CODE_LENGTH, (buffer) => crypto.getRandomValues(buffer));

export function cleanCode(input: string) {
  return [...input.toUpperCase()]
    .filter((c) => CODE_ALPHABET.includes(c))
    .join("")
    .slice(0, CLIP_CODE_LENGTH);
}

export async function clipId(code: string) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(ID_PREFIX + code));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function clipKey(code: string) {
  const base = await crypto.subtle.importKey("raw", encoder.encode(code), "PBKDF2", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: encoder.encode(KEY_SALT),
      iterations: PBKDF2_ITERATIONS,
      hash: "SHA-256",
    },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

function toBase64(bytes: Uint8Array) {
  // One character at a time: spreading a large clip into fromCharCode overflows the stack.
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(text: string) {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

export async function seal(code: string, text: string) {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await clipKey(code), encoder.encode(text)),
  );
  const combined = new Uint8Array(IV_BYTES + encrypted.length);
  combined.set(iv);
  combined.set(encrypted, IV_BYTES);
  return toBase64(combined);
}

export async function unseal(code: string, data: string) {
  const combined = fromBase64(data);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: combined.slice(0, IV_BYTES) },
    await clipKey(code),
    combined.slice(IV_BYTES),
  );
  return new TextDecoder().decode(plain);
}

export type ClipTtl = PutClipRequest["ttl"];

/** Encrypts and saves `text`, retrying if a code is taken. Returns the code. */
export async function sendClip(text: string, ttl: ClipTtl, burn: boolean) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const code = newCode();
    const body: PutClipRequest = { data: await seal(code, text), ttl, burn };
    const res = await fetch(`/api/clip/${await clipId(code)}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.status === 409) continue;
    if (!res.ok) throw new Error(`Save failed: ${res.status}`);
    return code;
  }
  throw new Error("No free code");
}

export async function deleteClip(code: string) {
  await fetch(`/api/clip/${await clipId(code)}`, { method: "DELETE" });
}

/** Returns the decrypted text, or `null` when the clip has expired or was already opened. */
export async function receiveClip(code: string) {
  const res = await fetch(`/api/clip/${await clipId(code)}`, { cache: "no-store" });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Load failed: ${res.status}`);
  const body = getClipResponseSchema.parse(await res.json());
  return { text: await unseal(code, body.data), burned: body.burned };
}
