/**
 * Step 5.02: Resend signs its webhooks the Svix way. The signed text is `<id>.<timestamp>.<body>`, the key is the
 * base64 after `whsec_` in the secret, and `svix-signature` lists one or more `v1,<base64 HMAC-SHA256>`. A request
 * older or newer than five minutes is refused, so a captured one can't be replayed later.
 */

export const WEBHOOK_TOLERANCE_MS = 5 * 60 * 1000;

const encoder = new TextEncoder();

function fromBase64(value: string): Uint8Array | null {
  try {
    const binary = atob(value);
    return Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
  } catch {
    return null;
  }
}

/** Compares without stopping at the first difference, so timing says nothing about the right signature. */
function sameBytes(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

export async function signWebhook(secret: string, id: string, timestamp: string, body: string) {
  const keyBytes = fromBase64(secret.replace(/^whsec_/, ""));
  if (!keyBytes || keyBytes.length === 0) throw new Error("Bad webhook secret");
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(
    await crypto.subtle.sign("HMAC", key, encoder.encode(`${id}.${timestamp}.${body}`)),
  );
}

export async function verifyWebhook(
  secret: string | undefined,
  headers: { id: string | undefined; timestamp: string | undefined; signature: string | undefined },
  body: string,
  now: number,
): Promise<boolean> {
  if (!secret?.trim() || !headers.id || !headers.timestamp || !headers.signature) return false;
  if (!/^\d{1,12}$/.test(headers.timestamp)) return false;
  const sentAt = Number(headers.timestamp) * 1000;
  if (Math.abs(now - sentAt) > WEBHOOK_TOLERANCE_MS) return false;
  let expected: Uint8Array;
  try {
    expected = await signWebhook(secret.trim(), headers.id, headers.timestamp, body);
  } catch {
    return false;
  }
  return headers.signature.split(" ").some((part) => {
    const [version, value] = part.split(",", 2);
    if (version !== "v1" || !value) return false;
    const given = fromBase64(value);
    return given !== null && sameBytes(given, expected);
  });
}
