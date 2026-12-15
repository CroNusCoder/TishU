import { IMAGE_TYPES, MAX_CAPTURE_FILES, MAX_FILE_BYTES } from "@tishu/shared";
import { describe, expect, it } from "vitest";
import {
  SHARE_CACHE,
  SHARE_IMAGE_TYPES,
  SHARE_MAX_BYTES,
  SHARE_MAX_FILES,
  stashShare,
  takeShare,
} from "./share";

/** Just enough of the Cache API, in memory. */
function fakeCaches() {
  const stores = new Map<string, Map<string, Response>>();
  const storage = {
    stores,
    has: async (name: string) => stores.has(name),
    delete: async (name: string) => stores.delete(name),
    open: async (name: string) => {
      const store = stores.get(name) ?? new Map<string, Response>();
      stores.set(name, store);
      return {
        put: async (key: string, response: Response) => {
          store.set(key, response);
        },
        match: async (key: string) => store.get(key)?.clone(),
      };
    },
  };
  return storage as unknown as CacheStorage & { stores: typeof stores };
}

const picture = (name: string, type = "image/png", size = 8) =>
  new File([new Uint8Array(size)], name, { type });

describe("the share target", () => {
  it("uses the same limits as the API", () => {
    expect(SHARE_MAX_FILES).toBe(MAX_CAPTURE_FILES);
    expect(SHARE_IMAGE_TYPES).toEqual(IMAGE_TYPES);
    expect(SHARE_MAX_BYTES).toBe(MAX_FILE_BYTES);
  });

  it("hands what was shared to the page once, then forgets it", async () => {
    const caches = fakeCaches();
    const form = new FormData();
    form.set("title", "Pricing pages");
    form.set("text", "https://example.com/pricing");
    form.append("files", picture("shot.png"));
    form.append("files", picture("notes.pdf", "application/pdf"));

    expect(await stashShare(form, caches)).toBe("/capture?shared=1");
    const share = await takeShare(caches);
    expect(share).toMatchObject({
      title: "Pricing pages",
      text: "https://example.com/pricing",
      url: "",
      skipped: 1,
    });
    expect(share?.files.map((f) => [f.name, f.type, f.size])).toEqual([
      ["shot.png", "image/png", 8],
    ]);
    expect(caches.stores.has(SHARE_CACHE)).toBe(false);
    expect(await takeShare(caches)).toBeNull();
  });

  it("keeps up to five pictures, and a new share replaces an old one", async () => {
    const caches = fakeCaches();
    const many = new FormData();
    for (let i = 0; i < 7; i += 1) many.append("files", picture(`p${i}.png`));
    await stashShare(many, caches);
    const next = new FormData();
    next.set("text", "Just text");
    await stashShare(next, caches);
    const share = await takeShare(caches);
    expect(share).toMatchObject({ text: "Just text", files: [], skipped: 0 });

    await stashShare(many, caches);
    expect((await takeShare(caches))?.files).toHaveLength(5);
  });

  it("is nothing when there's no cache to read", async () => {
    expect(await takeShare(undefined)).toBeNull();
    expect(await takeShare(fakeCaches())).toBeNull();
  });
});
