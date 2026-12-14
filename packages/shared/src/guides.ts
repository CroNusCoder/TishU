import { viaSchema } from "./via";
import { z } from "zod";
import { idSchema } from "./members";

/** Fixed by the build guide: a guide's text is at most 100 KB. */
export const GUIDE_BODY_MAX_BYTES = 100 * 1024;
/** How many guides one task can have picked. */
export const MAX_TASK_GUIDES = 10;

/** UTF-8 length without TextEncoder, which this package's types (no DOM, no Node) don't have. */
export function utf8Bytes(text: string) {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}
const titleSchema = z.string().trim().min(1).max(200);
export const guideBodySchema = z
  .string()
  .max(GUIDE_BODY_MAX_BYTES)
  .refine((body) => utf8Bytes(body) <= GUIDE_BODY_MAX_BYTES, {
    message: "Guides can be up to 100 KB",
  });

export const createGuideRequestSchema = z
  .object({
    /** `null` for one of the team's own guides, with no project. */
    projectId: idSchema.nullable(),
    title: titleSchema,
    body: guideBodySchema,
  })
  .strict();
export type CreateGuideRequest = z.input<typeof createGuideRequestSchema>;

export const updateGuideRequestSchema = z
  .object({
    projectId: idSchema.nullable().optional(),
    title: titleSchema.optional(),
    body: guideBodySchema.optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0);
export type UpdateGuideRequest = z.input<typeof updateGuideRequestSchema>;

export const restoreGuideRequestSchema = z
  .object({ version: z.number().int().positive() })
  .strict();

export const listGuidesQuerySchema = z
  .object({
    /** A project's guides, or `team` for the ones with no project. Left out, every guide they can read. */
    projectId: z.union([idSchema, z.literal("team")]).optional(),
  })
  .strict();

export const guideSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  projectId: z.string().nullable(),
  projectName: z.string().nullable(),
  version: z.number(),
  updatedAt: z.number(),
  updatedByName: z.string(),
});
export type GuideSummary = z.infer<typeof guideSummarySchema>;

export const listGuidesResponseSchema = z.object({
  guides: z.array(guideSummarySchema),
  /** Where they may add a guide: project ids, and whether a team guide is allowed. */
  canCreate: z.object({ team: z.boolean(), projectIds: z.array(z.string()) }),
});
export type ListGuidesResponse = z.infer<typeof listGuidesResponseSchema>;

export const guideVersionSchema = z.object({
  version: z.number(),
  updatedByName: z.string(),
  at: z.number(),
  via: viaSchema,
});

export const guideDetailSchema = guideSummarySchema.extend({
  body: z.string(),
  versions: z.array(guideVersionSchema),
  /** Open tasks that picked this guide and that they can see. */
  usedInTasks: z.number(),
  can: z.object({ edit: z.boolean() }),
});
export type GuideDetail = z.infer<typeof guideDetailSchema>;

export const guideVersionBodySchema = z.object({ version: z.number(), body: z.string() });

/**
 * The guide shown on a task: one it picked, its project's own, or the nearest project above it with one.
 * `fromProjectName` is set for the last kind, so the screen can say where it came from.
 */
export const resolvedGuideSchema = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string(),
  version: z.number(),
  source: z.enum(["linked", "project", "inherited"]),
  fromProjectName: z.string().nullable(),
});
export type ResolvedGuide = z.infer<typeof resolvedGuideSchema>;

export const setTaskGuidesRequestSchema = z
  .object({ guideIds: z.array(idSchema).max(MAX_TASK_GUIDES) })
  .strict();

export const createGuideResponseSchema = z.object({ id: z.string(), version: z.number() });
export const guideSaveResponseSchema = z.object({ version: z.number() });
export const setTaskGuidesResponseSchema = z.object({ guideIds: z.array(z.string()) });
