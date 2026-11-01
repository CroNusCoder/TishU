import { z } from "zod";

export const MAX_FILE_BYTES = 25 * 1024 * 1024;

/** Safe to show in a page. SVG isn't here on purpose: it can hold scripts. */
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

const DOCUMENT_TYPES = [
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/zip",
  "application/x-zip-compressed",
  "text/plain",
  "text/csv",
];

export const ALLOWED_FILE_TYPES = [...IMAGE_TYPES, ...DOCUMENT_TYPES];

/** For the file picker. Browsers report some Office files and zips under different names, and the extensions cover those. */
export const FILE_PICKER_ACCEPT = [
  ...ALLOWED_FILE_TYPES,
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
  ".ppt",
  ".pptx",
  ".zip",
  ".txt",
  ".csv",
].join(",");

/** The type a request declares, without parameters like `charset`, in lower case. */
export const baseFileType = (header: string | undefined) =>
  header?.split(";")[0]?.trim().toLowerCase() ?? "";

export const isAllowedFileType = (type: string) => ALLOWED_FILE_TYPES.includes(type);

/** A name that's safe to store and show: no folders, no control characters, and not too long, keeping its extension. */
export function safeFilename(raw: string) {
  const leaf = raw.split(/[\\/]/).pop() ?? "";
  // eslint-disable-next-line no-control-regex -- control characters are exactly what this removes
  const clean = leaf.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!clean || clean === "." || clean === "..") return "file";
  if (clean.length <= 200) return clean;
  const dot = clean.lastIndexOf(".");
  const extension = dot > 0 && clean.length - dot <= 12 ? clean.slice(dot) : "";
  return clean.slice(0, 200 - extension.length) + extension;
}

/** `240 KB`, `3.4 MB` */
export function formatFileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

/** The badge on a file's row: `PDF`, `PNG`. */
export function fileBadge(filename: string) {
  const dot = filename.lastIndexOf(".");
  const extension = dot > 0 ? filename.slice(dot + 1).toUpperCase() : "";
  return extension.length > 0 && extension.length <= 4 ? extension : "FILE";
}

export const attachmentSchema = z.object({
  id: z.string(),
  filename: z.string(),
  size: z.number(),
  type: z.string(),
  uploadedBy: z.string(),
  uploadedByName: z.string(),
  createdAt: z.number(),
});
export type Attachment = z.infer<typeof attachmentSchema>;
