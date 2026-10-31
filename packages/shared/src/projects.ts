import { z } from "zod";
import { idSchema } from "./members";

export const PROJECT_STATUSES = ["live", "building", "planned"] as const;
export const projectStatusSchema = z.enum(PROJECT_STATUSES);
export type ProjectStatus = z.infer<typeof projectStatusSchema>;

const projectName = z.string().trim().min(1).max(80);

export const createProjectRequestSchema = z.object({
  name: projectName,
  parentId: idSchema.nullable().optional(),
  status: projectStatusSchema.default("planned"),
  sort: z.number().int().min(0).max(1_000_000).optional(),
});
export type CreateProjectRequest = z.input<typeof createProjectRequestSchema>;

export const updateProjectRequestSchema = z
  .object({
    name: projectName.optional(),
    parentId: idSchema.nullable().optional(),
    status: projectStatusSchema.optional(),
    sort: z.number().int().min(0).max(1_000_000).optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0);
export type UpdateProjectRequest = z.input<typeof updateProjectRequestSchema>;

export type ProjectNode = {
  id: string;
  parentId: string | null;
  name: string;
  status: ProjectStatus;
  sort: number;
  open: number;
  overdue: number;
  done: number;
  children: ProjectNode[];
};

export const projectNodeSchema: z.ZodType<ProjectNode> = z.lazy(() =>
  z.object({
    id: z.string(),
    parentId: z.string().nullable(),
    name: z.string(),
    status: projectStatusSchema,
    sort: z.number(),
    open: z.number(),
    overdue: z.number(),
    done: z.number(),
    children: z.array(projectNodeSchema),
  }),
);

export const projectTreeResponseSchema = z.object({ roots: z.array(projectNodeSchema) });
export type ProjectTreeResponse = z.infer<typeof projectTreeResponseSchema>;

export const projectResponseSchema = z.object({ id: z.string() });
