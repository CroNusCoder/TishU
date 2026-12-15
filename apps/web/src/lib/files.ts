import {
  ALLOWED_FILE_TYPES,
  attachmentSchema,
  fileLinkResponseSchema,
  IMAGE_TYPES,
  MAX_FILE_BYTES,
} from "@tishu/shared";
import { api } from "@/lib/api";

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
  md: "text/markdown",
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
  415: "That file can't be uploaded. Use an image, PDF, Office file, zip or plain text, named for what it really is.",
  429: "You've uploaded a lot this hour. Wait a while and try again.",
};

/**
 * Sends the file as the request body, to a task or a captured draft. The shared API client is JSON only, and has no DOM
 * types for a file.
 */
export async function sendFile(path: string, file: File): Promise<unknown> {
  if (file.size > MAX_FILE_BYTES) throw new UploadError(MESSAGES[413]);
  const type = fileTypeOf(file);
  if (!type) throw new UploadError(MESSAGES[415]);

  const res = await fetch(path, {
    method: "POST",
    headers: { "content-type": type, "x-filename": encodeURIComponent(file.name) },
    body: file,
  }).catch(() => {
    throw new UploadError("That didn't upload. Check your connection and try again.");
  });
  if (!res.ok) {
    throw new UploadError(MESSAGES[res.status] ?? "That didn't upload. Try again.");
  }
  return res.json();
}

export async function uploadFile(taskId: string, file: File) {
  return attachmentSchema.parse(await sendFile(`/api/tasks/${taskId}/files`, file));
}

interface Opener {
  open(
    url: string,
    target: string,
  ): { opener: unknown; location: { replace(url: string): void }; close(): void } | null;
  location: { assign(url: string): void };
}

/**
 * Opens a file (step 2.06). The API answers with a short-lived link on the files hostname; images open there in a new
 * tab, everything else downloads, which leaves this page where it is.
 */
export async function openFile(
  file: { id: string; type: string },
  win: Opener = window,
  getLink = (id: string) => api.get(fileLinkResponseSchema, `/api/files/${id}`),
) {
  // Opened before the wait, while it still counts as the click's own window, so popup blockers allow it.
  const tab = IMAGE_TYPES.includes(file.type) ? win.open("", "_blank") : null;
  try {
    const { url } = await getLink(file.id);
    if (tab) {
      tab.opener = null;
      tab.location.replace(url);
    } else {
      win.location.assign(url);
    }
  } catch (error) {
    tab?.close();
    throw error;
  }
}
