import { z } from "zod";
import { isIsoDay } from "./dates";
import { emailSchema, idSchema, roleSchema } from "./members";
import {
  MAX_SUBMISSION_LINKS,
  SUBMISSION_NOTE_MAX,
  submissionLinkSchema,
  reviewDecisionSchema,
} from "./review";

/**
 * Step 5.12: hiring with trial tasks. An opening has a public page and form; an applicant may be sent one trial task,
 * which they reach with a trial pass (never a session), and is accepted into the team or declined.
 */

/** Founder decision (default 90 days): applicants who didn't join are deleted this long after they applied. */
export const APPLICANT_RETENTION_DAYS = 90;
export const APPLICANT_RETENTION_MS = APPLICANT_RETENTION_DAYS * 24 * 60 * 60 * 1000;

/** At most this many applications to one opening in a day, whoever sends them. Stops a flood filling the list. */
export const APPLICATIONS_PER_OPENING_PER_DAY = 200;
export const MAX_OPENING_QUESTIONS = 10;
export const MAX_OPEN_OPENINGS = 20;
/** How long a trial pass lasts after signing in. */
export const TRIAL_PASS_MS = 12 * 60 * 60 * 1000;
/** Days the applicant has for the trial task, shown as its due date. */
export const TRIAL_DAYS = 7;

export const APPLICANT_STATUSES = ["new", "trial", "accepted", "declined"] as const;
export const applicantStatusSchema = z.enum(APPLICANT_STATUSES);
export type ApplicantStatus = z.infer<typeof applicantStatusSchema>;

export const APPLICANT_STATUS_LABELS: Record<ApplicantStatus, string> = {
  new: "New",
  trial: "On trial",
  accepted: "Accepted",
  declined: "Declined",
};

const questionSchema = z.string().trim().min(1).max(200);

export const openingInputSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    descriptionMd: z.string().trim().max(5000).default(""),
    questions: z.array(questionSchema).max(MAX_OPENING_QUESTIONS).default([]),
    /** A template whose first step becomes the trial task. Needs a project to put that task in. */
    trialTemplateId: idSchema.nullable().default(null),
    projectId: idSchema.nullable().default(null),
  })
  .strict()
  .refine((body) => body.trialTemplateId === null || body.projectId !== null, {
    message: "A trial task needs a project",
    path: ["projectId"],
  });
export type OpeningInput = z.input<typeof openingInputSchema>;

export const editOpeningRequestSchema = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
    descriptionMd: z.string().trim().max(5000).optional(),
    questions: z.array(questionSchema).max(MAX_OPENING_QUESTIONS).optional(),
    trialTemplateId: idSchema.nullable().optional(),
    projectId: idSchema.nullable().optional(),
    open: z.boolean().optional(),
  })
  .strict();
export type EditOpeningRequest = z.input<typeof editOpeningRequestSchema>;

export const openingSchema = z.object({
  id: z.string(),
  publicId: z.string(),
  title: z.string(),
  descriptionMd: z.string(),
  questions: z.array(z.string()),
  trialTemplateId: z.string().nullable(),
  trialTemplateTitle: z.string().nullable(),
  projectId: z.string().nullable(),
  projectName: z.string().nullable(),
  open: z.boolean(),
  /** Applicants by status, for the list. */
  counts: z.record(applicantStatusSchema, z.number()),
  createdAt: z.number(),
});
export type Opening = z.infer<typeof openingSchema>;

export const listOpeningsResponseSchema = z.object({ openings: z.array(openingSchema) });
export type ListOpeningsResponse = z.infer<typeof listOpeningsResponseSchema>;
export const openingResponseSchema = z.object({ opening: openingSchema });

export const applicantSchema = z.object({
  id: z.string(),
  openingId: z.string(),
  name: z.string(),
  email: z.string(),
  answers: z.array(z.object({ question: z.string(), answer: z.string() })),
  status: applicantStatusSchema,
  trialTaskId: z.string().nullable(),
  /** The trial task's state, while there is one. */
  trialTaskStatus: z.string().nullable(),
  memberId: z.string().nullable(),
  createdAt: z.number(),
  /** When this applicant is deleted, unless they join first. */
  deleteAt: z.number().nullable(),
});
export type Applicant = z.infer<typeof applicantSchema>;

export const listApplicantsResponseSchema = z.object({ applicants: z.array(applicantSchema) });
export type ListApplicantsResponse = z.infer<typeof listApplicantsResponseSchema>;
export const applicantResponseSchema = z.object({ applicant: applicantSchema });
export type ApplicantResponse = z.infer<typeof applicantResponseSchema>;

/** "Accept": what the new member gets. Their name and email come from the application. */
export const acceptApplicantRequestSchema = z
  .object({
    role: roleSchema.exclude(["owner"]),
    projectIds: z.array(idSchema).max(200).default([]),
    endsOn: z.string().refine(isIsoDay, "Not a date").nullable().default(null),
    playbookId: idSchema.nullable().default(null),
  })
  .strict();
export type AcceptApplicantRequest = z.input<typeof acceptApplicantRequestSchema>;

export const acceptApplicantResponseSchema = z.object({
  applicant: applicantSchema,
  memberId: z.string(),
  emailed: z.boolean().optional(),
});

/** What the public page shows. Nothing about the team but its name. */
export const publicOpeningSchema = z.object({
  publicId: z.string(),
  teamName: z.string(),
  title: z.string(),
  descriptionMd: z.string(),
  questions: z.array(z.string()),
  hasTrial: z.boolean(),
  retentionDays: z.number(),
});
export type PublicOpening = z.infer<typeof publicOpeningSchema>;

export const applyRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    email: emailSchema,
    answers: z.array(z.string().trim().max(2000)).max(MAX_OPENING_QUESTIONS).default([]),
    /** Must be ticked: the line that says what's kept and for how long. */
    consent: z.literal(true),
    /** The honeypot. Hidden from people; a bot that fills it is thanked and nothing is kept. */
    website: z.string().max(500).default(""),
  })
  .strict();
export type ApplyRequest = z.input<typeof applyRequestSchema>;

export const applyResponseSchema = z.object({ ok: z.literal(true) });

/** One hand-in of a trial task, with the reviewer's answer once there is one. */
export const trialRoundSchema = z.object({
  round: z.number(),
  note: z.string(),
  links: z.array(z.string()),
  createdAt: z.number(),
  decision: reviewDecisionSchema.nullable(),
  reviewNote: z.string().nullable(),
});
export type TrialRound = z.infer<typeof trialRoundSchema>;

/** What a trial pass reaches: one task per application, with its guide. Nothing else of the team. */
export const trialSchema = z.object({
  applicantId: z.string(),
  teamName: z.string(),
  openingTitle: z.string(),
  task: z.object({
    title: z.string(),
    details: z.string().nullable(),
    doneExampleMd: z.string().nullable(),
    checklist: z.array(z.string()),
    dueAt: z.number().nullable(),
    status: z.string(),
  }),
  guides: z.array(z.object({ title: z.string(), bodyMd: z.string() })),
  rounds: z.array(trialRoundSchema),
  canSubmit: z.boolean(),
});
export type Trial = z.infer<typeof trialSchema>;

export const trialResponseSchema = z.object({
  name: z.string(),
  trials: z.array(trialSchema),
});
export type TrialResponse = z.infer<typeof trialResponseSchema>;

export const submitTrialRequestSchema = z
  .object({
    note: z.string().trim().max(SUBMISSION_NOTE_MAX).default(""),
    links: z.array(submissionLinkSchema).max(MAX_SUBMISSION_LINKS).default([]),
  })
  .strict()
  .refine((body) => body.note.length > 0 || body.links.length > 0);
export type SubmitTrialRequest = z.input<typeof submitTrialRequestSchema>;
