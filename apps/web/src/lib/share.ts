/**
 * Step 3.09: the Web Share Target. Another app shares a page, some text or pictures to the installed app; the service
 * worker receives the POST, keeps what was shared in a cache for a moment, and sends the tab to /capture, which takes
 * it out again (and deletes it) to fill the capture box.
 *
 * Used by the service worker as well as the page, so only what both have: FormData, File, CacheStorage, Response.
 * Kept free of @tishu/shared so the service worker stays small; `share.test.ts` checks the limits match.
 */

export const SHARE_PATH = "/capture";
export const SHARE_CACHE = "tishu-share";
/** Same as MAX_CAPTURE_FILES, IMAGE_TYPES and MAX_FILE_BYTES in @tishu/shared. */
export const SHARE_MAX_FILES = 5;
export const SHARE_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
export const SHARE_MAX_BYTES = 25 * 1024 * 1024;
/** Longer text than a draft can hold is cut, so a huge share can't fill the cache. */
const MAX_TEXT = 20_000;

const META = "/__share/meta";
const fileKey = (index: number) => `/__share/file/${index}`;

export interface Shared {
  title: string;
  text: string;
  url: string;
  files: File[];
  /** Pictures left out: too many, too big or not a picture. */
  skipped: number;
}

const field = (form: FormData, name: string) => {
  const value = form.get(name);
  return typeof value === "string" ? value.slice(0, MAX_TEXT) : "";
};

/** In the service worker: keeps the share, replacing any earlier one, and says where to send the tab. */
export async function stashShare(form: FormData, cacheStorage: CacheStorage): Promise<string> {
  const all = form.getAll("files").filter((item): item is File => typeof item !== "string");
  const files = all
    .filter((file) => SHARE_IMAGE_TYPES.includes(file.type) && file.size <= SHARE_MAX_BYTES)
    .slice(0, SHARE_MAX_FILES);

  await cacheStorage.delete(SHARE_CACHE);
  const cache = await cacheStorage.open(SHARE_CACHE);
  const meta = {
    title: field(form, "title"),
    text: field(form, "text"),
    url: field(form, "url"),
    files: files.length,
    skipped: all.length - files.length,
  };
  await cache.put(
    META,
    new Response(JSON.stringify(meta), { headers: { "content-type": "application/json" } }),
  );
  await Promise.all(
    files.map((file, index) =>
      cache.put(
        fileKey(index),
        new Response(file, {
          headers: { "content-type": file.type, "x-filename": encodeURIComponent(file.name) },
        }),
      ),
    ),
  );
  return `${SHARE_PATH}?shared=1`;
}

/** On the page: takes the share out of the cache, once. Nothing there, or no cache API, means nothing was shared. */
export async function takeShare(cacheStorage: CacheStorage | undefined): Promise<Shared | null> {
  if (!cacheStorage || !(await cacheStorage.has(SHARE_CACHE))) return null;
  try {
    const cache = await cacheStorage.open(SHARE_CACHE);
    const metaResponse = await cache.match(META);
    if (!metaResponse) return null;
    const meta = (await metaResponse.json()) as Partial<{
      title: string;
      text: string;
      url: string;
      files: number;
      skipped: number;
    }>;
    const count = Math.min(Math.max(0, Number(meta.files) || 0), SHARE_MAX_FILES);
    const files: File[] = [];
    for (let index = 0; index < count; index += 1) {
      const response = await cache.match(fileKey(index));
      if (!response) continue;
      const type = response.headers.get("content-type") ?? "";
      if (!SHARE_IMAGE_TYPES.includes(type)) continue;
      const name =
        decodeURIComponent(response.headers.get("x-filename") ?? "") || `shared-${index + 1}`;
      files.push(new File([await response.blob()], name, { type }));
    }
    return {
      title: typeof meta.title === "string" ? meta.title : "",
      text: typeof meta.text === "string" ? meta.text : "",
      url: typeof meta.url === "string" ? meta.url : "",
      files,
      skipped: Math.max(0, Number(meta.skipped) || 0),
    };
  } finally {
    // Shared computers: nothing shared stays behind once the page has it.
    await cacheStorage.delete(SHARE_CACHE);
  }
}
