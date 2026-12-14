import { z } from "zod";
import { isIsoDay } from "./dates";
import { idSchema, type Role, roleSchema } from "./members";
import { skillRefsSchema, skillSchema } from "./skills";

export const MAX_TEMPLATE_STEPS = 25;
export const MAX_STEP_CHECKLIST = 10;
/** Every checklist line becomes a row, written in the same request as the tasks. */
export const MAX_TEMPLATE_CHECKLIST = 60;
export const MAX_STEP_DESCRIPTION = 4000;

/** Who a playbook can be for. Owners aren't added with one, and guests only read. */
export const PLAYBOOK_ROLES = ["admin", "lead", "member"] as const satisfies readonly Role[];

const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

const stepSchema = z.object({
  /** Days after the start. 0 is the first day. */
  dayOffset: z.number().int().min(0).max(365),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(MAX_STEP_DESCRIPTION).nullable().optional(),
  checklist: z.array(z.string().trim().min(1).max(200)).max(MAX_STEP_CHECKLIST).default([]),
  defaultAssigneeId: idSchema.nullable().optional(),
  /** Given to "the new person": whoever the template is used for, or the member a playbook starts with. */
  forNewPerson: z.boolean().default(false),
  guideId: idSchema.nullable().optional(),
  promptId: idSchema.nullable().optional(),
  /** Skills each task from this step carries (step 2.10). */
  skills: skillRefsSchema.default([]),
});

const repeatSchema = z.object({
  /** Sunday is 0. */
  weekday: z.number().int().min(0).max(6),
  /** In the team's timezone, and when the tasks it creates are due. */
  time: timeSchema,
  projectId: idSchema,
});

const playbookSchema = z.object({
  role: z.enum(PLAYBOOK_ROLES),
  /** Where the new person's first tasks go. */
  projectId: idSchema,
});

export const saveTemplateRequestSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    // Each step becomes a task and two reminders, all in one request with 10 ms of CPU.
    steps: z.array(stepSchema).min(1).max(MAX_TEMPLATE_STEPS),
    repeat: repeatSchema.nullable().optional(),
    playbook: playbookSchema.nullable().optional(),
  })
  .strict()
  .refine((body) => !(body.repeat && body.playbook), {
    message: "A playbook runs once per new person, so it can't also repeat",
  })
  .refine(
    (body) =>
      body.steps.reduce((sum, step) => sum + step.checklist.length, 0) <= MAX_TEMPLATE_CHECKLIST,
    { message: "Too many checklist items" },
  )
  .refine((body) => body.steps.every((step) => !(step.forNewPerson && step.defaultAssigneeId)), {
    message: "A step goes to one person",
  });
export type SaveTemplateRequest = z.input<typeof saveTemplateRequestSchema>;

export const useTemplateRequestSchema = z.object({
  projectId: idSchema,
  startDay: z.string().refine(isIsoDay, "Not a date"),
  /** Who "the new person" is this time. Their steps stay unassigned without one. */
  personId: idSchema.nullable().optional(),
});
export type UseTemplateRequest = z.input<typeof useTemplateRequestSchema>;

export const useTemplateResponseSchema = z.object({
  created: z.number(),
  /** Steps whose usual person can't see this project, so nobody has them yet. */
  unassigned: z.number(),
});

export const templateSchema = z.object({
  id: z.string(),
  title: z.string(),
  steps: z.array(
    z.object({
      dayOffset: z.number(),
      title: z.string(),
      description: z.string().nullable(),
      checklist: z.array(z.string()),
      defaultAssigneeId: z.string().nullable(),
      assigneeName: z.string().nullable(),
      forNewPerson: z.boolean(),
      guideId: z.string().nullable(),
      guideTitle: z.string().nullable(),
      skills: z.array(skillSchema),
      promptId: z.string().nullable(),
      promptTitle: z.string().nullable(),
    }),
  ),
  repeat: z
    .object({
      weekday: z.number(),
      time: z.string(),
      /** Both null for someone who can't see that project. */
      projectId: z.string().nullable(),
      projectName: z.string().nullable(),
    })
    .nullable(),
  playbook: z
    .object({
      role: roleSchema,
      /** Both null for someone who can't see that project. */
      projectId: z.string().nullable(),
      projectName: z.string().nullable(),
    })
    .nullable(),
  nextRunAt: z.number().nullable(),
});
export type Template = z.infer<typeof templateSchema>;

export const listTemplatesResponseSchema = z.object({ templates: z.array(templateSchema) });
export type ListTemplatesResponse = z.infer<typeof listTemplatesResponseSchema>;

export const WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

/** `5 tasks · 1 week`, `4 tasks · 5 days`, `1 task · every Friday`. */
export function templateMeta(
  template: Pick<Template, "steps" | "repeat"> & { playbook?: Template["playbook"] },
) {
  const count = template.steps.length;
  const tasks = `${count} ${count === 1 ? "task" : "tasks"}`;
  if (template.repeat) return `${tasks} · every ${WEEKDAY_NAMES[template.repeat.weekday]}`;
  if (template.playbook) return `${tasks} · playbook`;
  const days = Math.max(...template.steps.map((step) => step.dayOffset)) + 1;
  if (days === 1) return `${tasks} · 1 day`;
  if (days < 7) return `${tasks} · ${days} days`;
  const weeks = Math.round(days / 7);
  return `${tasks} · ${weeks} ${weeks === 1 ? "week" : "weeks"}`;
}
