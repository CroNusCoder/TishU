import { z } from "zod";
import { isIsoDay } from "./dates";
import { idSchema } from "./members";

export const MAX_TEMPLATE_STEPS = 25;

const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

const stepSchema = z.object({
  /** Days after the start. 0 is the first day. */
  dayOffset: z.number().int().min(0).max(365),
  title: z.string().trim().min(1).max(200),
  defaultAssigneeId: idSchema.nullable().optional(),
  promptId: idSchema.nullable().optional(),
});

const repeatSchema = z.object({
  /** Sunday is 0. */
  weekday: z.number().int().min(0).max(6),
  /** IST, and when the tasks it creates are due. */
  time: timeSchema,
  projectId: idSchema,
});

export const saveTemplateRequestSchema = z.object({
  title: z.string().trim().min(1).max(200),
  // Each step becomes a task and two reminders, all in one request with 10 ms of CPU.
  steps: z.array(stepSchema).min(1).max(MAX_TEMPLATE_STEPS),
  repeat: repeatSchema.nullable().optional(),
});
export type SaveTemplateRequest = z.input<typeof saveTemplateRequestSchema>;

export const useTemplateRequestSchema = z.object({
  projectId: idSchema,
  startDay: z.string().refine(isIsoDay, "Not a date"),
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
      defaultAssigneeId: z.string().nullable(),
      assigneeName: z.string().nullable(),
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
export function templateMeta(template: Pick<Template, "steps" | "repeat">) {
  const count = template.steps.length;
  const tasks = `${count} ${count === 1 ? "task" : "tasks"}`;
  if (template.repeat) return `${tasks} · every ${WEEKDAY_NAMES[template.repeat.weekday]}`;
  const days = Math.max(...template.steps.map((step) => step.dayOffset)) + 1;
  if (days === 1) return `${tasks} · 1 day`;
  if (days < 7) return `${tasks} · ${days} days`;
  const weeks = Math.round(days / 7);
  return `${tasks} · ${weeks} ${weeks === 1 ? "week" : "weeks"}`;
}
