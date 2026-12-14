import { CLIP_MAX_CHARS } from "@tishu/shared";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import quicksendSource from "../src/routes/quicksend.ts?raw";
import { errorBody } from "./helpers";

let counter = 0;
const newId = () => (++counter).toString(16).padStart(64, "0");
const url = (id: string) => `https://tishu.test/api/clip/${id}`;
const put = (id: string, body: unknown) =>
  exports.default.fetch(url(id), {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const get = (id: string) => exports.default.fetch(url(id));

describe("PUT /api/clip/:id", () => {
  it("saves a clip that can be read back", async () => {
    const id = newId();
    const saved = await put(id, { data: "QUJD", ttl: 3600, burn: false });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ ok: true });
    const read = await get(id);
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({ data: "QUJD", burned: false });
    expect(read.headers.get("cache-control")).toBe("no-store");
  });

  it.each([300, 3600, 86400])("accepts a %d second expiry and sets it in KV", async (ttl) => {
    const id = newId();
    const before = Math.floor(Date.now() / 1000);
    expect((await put(id, { data: "QUJD", ttl })).status).toBe(200);
    const { keys } = await env.CLIPS.list({ prefix: id });
    expect(keys[0]?.expiration).toBeGreaterThanOrEqual(before + ttl);
    expect(keys[0]?.expiration).toBeLessThanOrEqual(before + ttl + 5);
  });

  it.each([60, 301, 0, -1, "3600", null, undefined])("rejects expiry %s", async (ttl) => {
    const res = await put(newId(), { data: "QUJD", ttl });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual(errorBody("bad_ttl"));
  });

  it.each([
    ["not base64", "<script>"],
    ["empty", ""],
    ["a number", 123],
    ["missing", undefined],
  ])("rejects data that is %s", async (_label, data) => {
    const res = await put(newId(), { data, ttl: 300 });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual(errorBody("bad_data"));
  });

  it("accepts data at the size limit and rejects one character more", async () => {
    expect((await put(newId(), { data: "A".repeat(CLIP_MAX_CHARS), ttl: 300 })).status).toBe(200);
    const over = await put(newId(), { data: "A".repeat(CLIP_MAX_CHARS + 1), ttl: 300 });
    expect(over.status).toBe(400);
    expect(await over.json()).toEqual(errorBody("bad_data"));
  });

  it("rejects a huge body before parsing it", async () => {
    const res = await put(newId(), `{"data":"${"A".repeat(CLIP_MAX_CHARS + 2000)}","ttl":300}`);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual(errorBody("bad_data"));
  });

  it("rejects invalid JSON", async () => {
    const res = await put(newId(), "{nope");
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual(errorBody("bad_json"));
  });

  it("refuses to overwrite a clip", async () => {
    const id = newId();
    await put(id, { data: "QUJD", ttl: 300 });
    const res = await put(id, { data: "REVG", ttl: 300 });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual(errorBody("taken"));
    expect(await (await get(id)).json()).toMatchObject({ data: "QUJD" });
  });
});

describe("GET /api/clip/:id", () => {
  it("reads once when delete-on-open is set: the second read is 404", async () => {
    const id = newId();
    await put(id, { data: "QUJD", ttl: 300, burn: true });
    const first = await get(id);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ data: "QUJD", burned: true });
    const second = await get(id);
    expect(second.status).toBe(404);
    expect(await second.json()).toEqual(errorBody("gone"));
  });

  it("can be read repeatedly when delete-on-open is off", async () => {
    const id = newId();
    await put(id, { data: "QUJD", ttl: 300, burn: false });
    expect((await get(id)).status).toBe(200);
    expect((await get(id)).status).toBe(200);
  });

  it("is 404 for an unknown id", async () => {
    expect((await get(newId())).status).toBe(404);
  });
});

describe("DELETE /api/clip/:id", () => {
  it("deletes the clip", async () => {
    const id = newId();
    await put(id, { data: "QUJD", ttl: 300 });
    const res = await exports.default.fetch(url(id), { method: "DELETE" });
    expect(res.status).toBe(200);
    expect((await get(id)).status).toBe(404);
  });
});

describe("/api/clip routing", () => {
  it.each([
    "short",
    "A".repeat(64),
    "g".repeat(64),
    `${"a".repeat(64)}0`,
    `..%2f${"a".repeat(60)}`,
  ])("is 404 for the bad id %s", async (id) => {
    const res = await put(id, { data: "QUJD", ttl: 300 });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual(errorBody("not_found"));
  });

  it("is 405 for other methods", async () => {
    const res = await exports.default.fetch(url(newId()), {
      method: "POST",
      headers: { "content-type": "application/json" },
    });
    expect(res.status).toBe(405);
    expect(await res.json()).toEqual(errorBody("method"));
  });
});

describe("separation from team data", () => {
  it("the route uses only the CLIPS binding and no database code", () => {
    expect(quicksendSource).not.toMatch(/env\.(DB|FILES)\b/);
    expect(quicksendSource).not.toMatch(/\/db\//);
    expect(quicksendSource).not.toMatch(/drizzle/i);
    expect(quicksendSource).not.toMatch(/cookie|session|member/i);
  });

  it("sets no cookies and stores nothing about the sender", async () => {
    const id = newId();
    const res = await put(id, { data: "QUJD", ttl: 300, burn: true });
    expect(res.headers.get("set-cookie")).toBeNull();
    const stored = await env.CLIPS.getWithMetadata(id);
    expect(stored.value).toBe("QUJD");
    expect(stored.metadata).toEqual({ burn: true });
  });
});
