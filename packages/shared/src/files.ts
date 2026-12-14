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
  "text/markdown",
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
  ".md",
].join(",");

/** The type a request declares, without parameters like `charset`, in lower case. */
export const baseFileType = (header: string | undefined) =>
  header?.split(";")[0]?.trim().toLowerCase() ?? "";

export const isAllowedFileType = (type: string) => ALLOWED_FILE_TYPES.includes(type);

/** How long a signed download link works for (step 2.06). Long enough to open, short enough not to share. */
export const FILE_LINK_TTL_MS = 5 * 60 * 1000;

export const fileLinkResponseSchema = z.object({ url: z.string(), expiresAt: z.number() });
export type FileLinkResponse = z.infer<typeof fileLinkResponseSchema>;

/** How many bytes from the start of an upload `contentMatchesType` looks at. */
export const SNIFF_BYTES = 512;

type ContentKind = "png" | "jpeg" | "gif" | "webp" | "pdf" | "zip" | "ole" | "text";

/** What each allowed declared type must look like inside. Office's newer files are zips; its older ones are OLE. */
const KIND_FOR_TYPE: Record<string, ContentKind> = {
  "image/png": "png",
  "image/jpeg": "jpeg",
  "image/gif": "gif",
  "image/webp": "webp",
  "application/pdf": "pdf",
  "application/msword": "ole",
  "application/vnd.ms-excel": "ole",
  "application/vnd.ms-powerpoint": "ole",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "zip",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "zip",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "zip",
  "application/zip": "zip",
  "application/x-zip-compressed": "zip",
  "text/plain": "text",
  "text/csv": "text",
  "text/markdown": "text",
};

const startsWith = (bytes: Uint8Array, signature: number[], at = 0) =>
  bytes.length >= at + signature.length && signature.every((byte, i) => bytes[at + i] === byte);
const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0));

/**
 * Plain text: valid UTF-8 with no NUL bytes, and not markup a browser could treat as a page. Anything whose first
 * character is `<` is refused, so HTML, SVG and XML can't come in as text.
 */
function looksLikePlainText(bytes: Uint8Array, complete: boolean) {
  if (bytes.includes(0) || !isUtf8(bytes, complete)) return false;
  // The first character after a byte-order mark and spaces can't open markup.
  let at = startsWith(bytes, [0xef, 0xbb, 0xbf]) ? 3 : 0;
  while (at < bytes.length && [0x20, 0x09, 0x0a, 0x0c, 0x0d].includes(bytes[at] ?? 0)) at++;
  return bytes[at] !== 0x3c;
}

/**
 * Valid UTF-8, checked by hand: packages/shared runs in the phone app too, which has no TextDecoder to lean on. A
 * character cut off at the very end is allowed when the sample isn't the whole file.
 */
function isUtf8(bytes: Uint8Array, complete: boolean) {
  let i = 0;
  while (i < bytes.length) {
    const lead = bytes[i] ?? 0;
    let length: number;
    let min: number;
    if (lead < 0x80) {
      i++;
      continue;
    } else if (lead >= 0xc2 && lead <= 0xdf) [length, min] = [2, 0x80];
    else if (lead >= 0xe0 && lead <= 0xef) [length, min] = [3, 0x800];
    else if (lead >= 0xf0 && lead <= 0xf4) [length, min] = [4, 0x10000];
    else return false;
    if (i + length > bytes.length) {
      // Cut off by the sample: fine if what's there is a proper start.
      if (complete) return false;
      for (let j = i + 1; j < bytes.length; j++)
        if (((bytes[j] ?? 0) & 0xc0) !== 0x80) return false;
      return true;
    }
    let code = lead & (0xff >> (length + 1));
    for (let j = 1; j < length; j++) {
      const next = bytes[i + j] ?? 0;
      if ((next & 0xc0) !== 0x80) return false;
      code = (code << 6) | (next & 0x3f);
    }
    // Overlong forms, UTF-16 surrogates and anything past U+10FFFF aren't valid.
    if (code < min || (code >= 0xd800 && code <= 0xdfff) || code > 0x10ffff) return false;
    i += length;
  }
  return true;
}

function kindOf(bytes: Uint8Array): Exclude<ContentKind, "text"> | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "jpeg";
  if (startsWith(bytes, ascii("GIF87a")) || startsWith(bytes, ascii("GIF89a"))) return "gif";
  if (startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WEBP"), 8)) return "webp";
  if (startsWith(bytes, ascii("%PDF-"))) return "pdf";
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]) || startsWith(bytes, [0x50, 0x4b, 0x05, 0x06])) {
    return "zip";
  }
  if (startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return "ole";
  return null;
}

/**
 * Step 2.06: the declared type is only believed when the file's first bytes agree. `sample` is the start of the
 * file, up to SNIFF_BYTES; `complete` says the sample is the whole file.
 */
export function contentMatchesType(type: string, sample: Uint8Array, complete: boolean) {
  const expected = KIND_FOR_TYPE[type];
  if (!expected || sample.length === 0) return false;
  const found = kindOf(sample);
  if (expected === "text") return found === null && looksLikePlainText(sample, complete);
  return found === expected;
}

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
  /** The submission it was handed in with, if any. */
  submissionId: z.string().nullable().optional(),
});
export type Attachment = z.infer<typeof attachmentSchema>;
