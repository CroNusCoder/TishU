import { z } from "zod";
import { type BranchHealth, branchHealthSchema } from "./branch-health";
import { idSchema, roleSchema } from "./members";

export const PROJECT_STATUSES = ["live", "building", "planned"] as const;
export const projectStatusSchema = z.enum(PROJECT_STATUSES);
export type ProjectStatus = z.infer<typeof projectStatusSchema>;

const projectName = z.string().trim().min(1).max(80);

export const createProjectRequestSchema = z.object({
  name: projectName,
  parentId: idSchema.nullable().optional(),
  /** The member in charge. A lead in charge can manage this project and everything under it (step 1.07). */
  ownerMemberId: idSchema.nullable().optional(),
  status: projectStatusSchema.default("planned"),
  sort: z.number().int().min(0).max(1_000_000).optional(),
});
export type CreateProjectRequest = z.input<typeof createProjectRequestSchema>;

export const updateProjectRequestSchema = z
  .object({
    name: projectName.optional(),
    parentId: idSchema.nullable().optional(),
    ownerMemberId: idSchema.nullable().optional(),
    status: projectStatusSchema.optional(),
    sort: z.number().int().min(0).max(1_000_000).optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0);
export type UpdateProjectRequest = z.input<typeof updateProjectRequestSchema>;

export const projectPersonSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** Their tasks here that aren't done. */
  open: z.number(),
});
export type ProjectPerson = z.infer<typeof projectPersonSchema>;

export type ProjectNode = {
  id: string;
  parentId: string | null;
  name: string;
  status: ProjectStatus;
  sort: number;
  open: number;
  overdue: number;
  done: number;
  /** Everyone with a task in this project or under it. */
  people: ProjectPerson[];
  /** The member in charge, if any. */
  ownerMemberId: string | null;
  ownerName: string | null;
  /** How the branch is doing (step 1.15), the worst of this project and everything under it. */
  health: BranchHealth;
  /** The soonest due date of an open task here or below that isn't overdue yet. */
  nextDueAt: number | null;
  /** Tasks here or below handed in and waiting for review. */
  toReview: number;
  /** Exactly one person has tasks or access here: if they're away, the branch stops. */
  onePersonOnly: boolean;
  /**
   * Whether this member can open its tasks and work in it. Owners, admins and leads see the whole tree. Members see
   * their own projects and the branches above them (which they can't open); guests see only their own projects.
   */
  canContribute: boolean;
  /** Whether this member can rename, move, archive or add under it (`can("manage_projects")`). */
  canManage: boolean;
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
    people: z.array(projectPersonSchema),
    ownerMemberId: z.string().nullable(),
    ownerName: z.string().nullable(),
    health: branchHealthSchema,
    nextDueAt: z.number().nullable(),
    toReview: z.number(),
    onePersonOnly: z.boolean(),
    canContribute: z.boolean(),
    canManage: z.boolean(),
    children: z.array(projectNodeSchema),
  }),
);

export const projectTreeResponseSchema = z.object({ roots: z.array(projectNodeSchema) });
export type ProjectTreeResponse = z.infer<typeof projectTreeResponseSchema>;

export const projectResponseSchema = z.object({ id: z.string() });

/** The people who can be put in charge of a project: everyone invited to or active in the team. */
export const projectOwnerOptionsResponseSchema = z.object({
  people: z.array(z.object({ id: z.string(), name: z.string(), role: roleSchema })),
});
export type ProjectOwnerOptionsResponse = z.infer<typeof projectOwnerOptionsResponseSchema>;
