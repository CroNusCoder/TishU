import { z } from "zod";

export const CLIP_MAX_CHARS = 200_000;
export const CLIP_MAX_PLAINTEXT_BYTES = 140_000;
export const CLIP_TTLS = [300, 3600, 86400] as const;
export const CLIP_CODE_LENGTH = 6;

export const clipIdSchema = z.string().regex(/^[a-f0-9]{64}$/);

export const putClipDataSchema = z
  .string()
  .max(CLIP_MAX_CHARS)
  .regex(/^[A-Za-z0-9+/=]+$/);
export const putClipTtlSchema = z.union([
  z.literal(CLIP_TTLS[0]),
  z.literal(CLIP_TTLS[1]),
  z.literal(CLIP_TTLS[2]),
]);
export const putClipRequestSchema = z.object({
  data: putClipDataSchema,
  ttl: putClipTtlSchema,
  burn: z.boolean().optional(),
});
export type PutClipRequest = z.infer<typeof putClipRequestSchema>;

export const getClipResponseSchema = z.object({ data: z.string(), burned: z.boolean() });
export type GetClipResponse = z.infer<typeof getClipResponseSchema>;
