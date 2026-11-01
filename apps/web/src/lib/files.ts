import { ALLOWED_FILE_TYPES, attachmentSchema, MAX_FILE_BYTES } from "@tishu/shared";

/** Browsers name some files differently, or not at all, so the extension settles it. */
const BY_EXTENSION: Record<string, string> = {
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  zip: "application/zip",
  txt: "text/plain",
  csv: "text/csv",
  pdf: "application/pdf",
};

export function fileTypeOf(file: Pick<File, "name" | "type">) {
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (ALLOWED_FILE_TYPES.includes(file.type)) return file.type;
  return BY_EXTENSION[extension] ?? "";
}

export class UploadError extends Error {}

const MESSAGES: Record<number, string> = {
  413: "That file is over 25 MB.",
  415: "That type of file isn't allowed. Try an image, PDF, Office file, zip or text file.",
  429: "You've uploaded a lot this hour. Wait a while and try again.",
};

/** Sends the file as the request body. The shared API client is JSON only, and has no DOM types for a file. */
export async function uploadFile(taskId: string, file: File) {
  if (file.size > MAX_FILE_BYTES) throw new UploadError(MESSAGES[413]);
  const type = fileTypeOf(file);
  if (!type) throw new UploadError(MESSAGES[415]);

  const res = await fetch(`/api/tasks/${taskId}/files`, {
    method: "POST",
    headers: { "content-type": type, "x-filename": encodeURIComponent(file.name) },
    body: file,
  }).catch(() => {
    throw new UploadError("That didn't upload. Check your connection and try again.");
  });
  if (!res.ok) {
    throw new UploadError(MESSAGES[res.status] ?? "That didn't upload. Try again.");
  }
  return attachmentSchema.parse(await res.json());
}
