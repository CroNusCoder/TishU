import { isTypingTarget, type KeyLike } from "./shortcuts";
import {
  type Capture,
  captureFileSchema,
  capturesResponseSchema,
  captureSchema,
  type CreateCaptureRequest,
  fileLinkResponseSchema,
  IMAGE_TYPES,
  okResponseSchema,
  queryKeys,
} from "@tishu/shared";
import { api } from "@/lib/api";
import { sendFile } from "@/lib/files";

/**
 * Step 3.09: quick capture. Your own drafts, on Home's Captured list until you make them tasks. Captured from
 * anywhere: "+" in the tab bar on phones, the C key on laptops, or sharing to the installed app.
 */

export const capturesQuery = {
  queryKey: queryKeys.captures,
  queryFn: () => api.get(capturesResponseSchema, "/api/captures"),
};

export const createCapture = (body: CreateCaptureRequest) =>
  api.post(captureSchema, "/api/captures", body);

export const deleteCapture = (id: string) => api.delete(okResponseSchema, `/api/captures/${id}`);

export const uploadCaptureFile = async (captureId: string, file: File) =>
  captureFileSchema.parse(await sendFile(`/api/captures/${captureId}/files`, file));

export const captureFileLink = (captureId: string, fileId: string) =>
  api.get(fileLinkResponseSchema, `/api/captures/${captureId}/files/${fileId}`);

/** The pictures in a paste. A screenshot pasted from the clipboard has no useful name, so it gets one. */
export function pastedImages(
  items: Iterable<{ kind: string; type: string; getAsFile(): File | null }>,
  now = new Date(),
): File[] {
  const stamp = now.toISOString().slice(0, 16).replace("T", " ").replace(":", ".");
  const files: File[] = [];
  for (const item of items) {
    if (item.kind !== "file" || !IMAGE_TYPES.includes(item.type)) continue;
    const file = item.getAsFile();
    if (!file) continue;
    const extension = item.type.split("/")[1] ?? "png";
    const generic = file.name === "" || /^image\.\w+$/i.test(file.name);
    const name = generic
      ? `Screenshot ${stamp}${files.length ? ` (${files.length + 1})` : ""}.${extension}`
      : file.name;
    files.push(name === file.name ? file : new File([file], name, { type: item.type }));
  }
  return files;
}

/** C, on its own, anywhere but in a text box: open the capture box. */
export const isCaptureShortcut = (event: KeyLike) =>
  !event.defaultPrevented &&
  !event.repeat &&
  !event.metaKey &&
  !event.ctrlKey &&
  !event.altKey &&
  !event.shiftKey &&
  event.key.toLowerCase() === "c" &&
  !isTypingTarget(event.target);

/** What Home's Captured list says under a draft's title. */
export function captureLine(capture: Pick<Capture, "files" | "details">) {
  const files = capture.files.length;
  const parts = [files === 1 ? "1 picture" : files > 1 ? `${files} pictures` : null];
  if (capture.details) parts.push("notes");
  return parts.filter(Boolean).join(" · ");
}
