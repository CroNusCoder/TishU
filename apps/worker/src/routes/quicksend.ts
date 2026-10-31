import {
  CLIP_MAX_CHARS,
  clipIdSchema,
  type GetClipResponse,
  putClipDataSchema,
  putClipTtlSchema,
} from "@tishu/shared";
import { Hono } from "hono";

// Ported from docs/quick-send-worker.js. Anonymous and end-to-end encrypted: the server only sees
// ciphertext under a hash of the code. This file must use CLIPS and nothing else.

type ClipMetadata = { burn?: boolean };

// Room for the JSON wrapper around the largest allowed clip.
const MAX_BODY_CHARS = CLIP_MAX_CHARS + 1024;

export const quicksend = new Hono<{ Bindings: Env }>();

quicksend.use("/:id", async (c, next) => {
  // Hono answers HEAD by running the GET handler, which would use up a delete-on-open clip.
  if (c.req.method === "HEAD") return c.json({ error: "method" }, 405);
  if (!clipIdSchema.safeParse(c.req.param("id")).success) {
    return c.json({ error: "not_found" }, 404);
  }
  return next();
});

quicksend.put("/:id", async (c) => {
  const id = c.req.param("id");
  const raw = await c.req.text();
  if (raw.length > MAX_BODY_CHARS) return c.json({ error: "bad_data" }, 400);

  let body: { data?: unknown; ttl?: unknown; burn?: unknown } | null;
  try {
    body = JSON.parse(raw) as typeof body;
  } catch {
    return c.json({ error: "bad_json" }, 400);
  }

  const data = putClipDataSchema.safeParse(body?.data);
  if (!data.success) return c.json({ error: "bad_data" }, 400);
  const ttl = putClipTtlSchema.safeParse(body?.ttl);
  if (!ttl.success) return c.json({ error: "bad_ttl" }, 400);

  if ((await c.env.CLIPS.get(id)) !== null) return c.json({ error: "taken" }, 409);
  await c.env.CLIPS.put(id, data.data, {
    expirationTtl: ttl.data,
    metadata: { burn: body?.burn === true } satisfies ClipMetadata,
  });
  return c.json({ ok: true });
});

quicksend.get("/:id", async (c) => {
  const id = c.req.param("id");
  const { value, metadata } = await c.env.CLIPS.getWithMetadata<ClipMetadata>(id);
  if (value === null) return c.json({ error: "gone" }, 404);
  const burned = metadata?.burn === true;
  if (burned) await c.env.CLIPS.delete(id);
  return c.json<GetClipResponse>({ data: value, burned });
});

quicksend.delete("/:id", async (c) => {
  await c.env.CLIPS.delete(c.req.param("id"));
  return c.json({ ok: true });
});

quicksend.all("/:id", (c) => c.json({ error: "method" }, 405));
