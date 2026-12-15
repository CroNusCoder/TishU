import { z } from "zod";
import { attachmentSchema } from "./files";
import { idSchema } from "./members";

/**
 * Step 3.09: quick capture. A capture is a private draft: a title, maybe some notes and up to a few screenshots, kept
 * on the member's own "Captured" list with no project. Nobody else ever sees it. Making it a task moves its title,
 * notes and files into a real task in a project, and the capture is gone.
 */

export const CAPTURE_TITLE_MAX = 200;
export const CAPTURE_DETAILS_MAX = 10_000;
/** How many drafts one member can keep before sorting some. */
export const MAX_CAPTURES = 200;
/** Files on one draft. More can be added once it's a task. */
export const MAX_CAPTURE_FILES = 5;

const titleSchema = z.string().trim().min(1).max(CAPTURE_TITLE_MAX);
const detailsSchema = z.string().trim().max(CAPTURE_DETAILS_MAX).nullable();

export const createCaptureRequestSchema = z.object({
  title: titleSchema,
  details: detailsSchema.optional(),
});
export type CreateCaptureRequest = z.input<typeof createCaptureRequestSchema>;

export const updateCaptureRequestSchema = z
  .object({ title: titleSchema.optional(), details: detailsSchema.optional() })
  .refine((v) => v.title !== undefined || v.details !== undefined, {
    message: "Nothing to change",
  });
export type UpdateCaptureRequest = z.input<typeof updateCaptureRequestSchema>;

/** A file on a draft. The same shape as a task's file, so it moves across unchanged. */
export const captureFileSchema = attachmentSchema.pick({
  id: true,
  filename: true,
  size: true,
  type: true,
  createdAt: true,
});
export type CaptureFile = z.infer<typeof captureFileSchema>;

export const captureSchema = z.object({
  id: idSchema,
  title: z.string(),
  details: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
  files: z.array(captureFileSchema),
});
export type Capture = z.infer<typeof captureSchema>;

export const capturesResponseSchema = z.object({ captures: z.array(captureSchema) });
export type CapturesResponse = z.infer<typeof capturesResponseSchema>;

const URL_IN_TEXT = /https?:\/\/[^\s<>"']+/i;

// packages/shared stays free of DOM and web globals (the phone app uses it too), so no `URL` here: an address counts
// only when it is one unbroken http or https link with a host.
const WEB_ADDRESS = /^https?:\/\/[^\s/?#<>"']+[^\s<>"']*$/i;

function webAddress(raw: string | null | undefined) {
  const trimmed = raw?.trim();
  return trimmed && WEB_ADDRESS.test(trimmed) ? trimmed : null;
}

/**
 * What another app shared, turned into a draft's title and notes (the Web Share Target, step 3.09). Apps fill the three
 * fields differently: Chrome on Android puts the page's address in `text` and leaves `url` empty, others put the
 * address in `url`. Only http and https addresses are kept as links.
 */
export function shareToCapture(shared: {
  title?: string | null;
  text?: string | null;
  url?: string | null;
}): { title: string; details: string | null } {
  const rawText = (shared.text ?? "").trim();
  const url = webAddress(shared.url) ?? webAddress(rawText.match(URL_IN_TEXT)?.[0]);
  // The text without the address, which has a line of its own below.
  const text = (url ? rawText.replace(rawText.match(URL_IN_TEXT)?.[0] ?? "", "") : rawText).trim();
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  let title = (shared.title ?? "").replace(/\s+/g, " ").trim();
  const rest = [...lines];
  if (!title) title = rest.shift() ?? url ?? "";
  if (title.length > CAPTURE_TITLE_MAX) {
    rest.unshift(title);
    title = `${title.slice(0, CAPTURE_TITLE_MAX - 1).trimEnd()}…`;
  }
  if (url && title !== url) rest.push(url);
  const details = rest.join("\n\n").slice(0, CAPTURE_DETAILS_MAX).trim();
  return { title, details: details || null };
}
