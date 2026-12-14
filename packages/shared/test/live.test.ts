import { describe, expect, it } from "vitest";
import { isLiveId, liveEventSchema, parseLiveMessage } from "../src/live";

const ID = "01JABCDEFGHJKMNPQRSTVWXYZ0";

describe("live events", () => {
  it("are a kind and an id, and nothing else", () => {
    expect(liveEventSchema.safeParse({ kind: "tasks", id: ID }).success).toBe(true);
    expect(liveEventSchema.safeParse({ kind: "tasks", id: null }).success).toBe(true);
    expect(liveEventSchema.safeParse({ kind: "tasks", id: ID, title: "Secret" }).success).toBe(
      false,
    );
    expect(liveEventSchema.safeParse({ kind: "payroll", id: null }).success).toBe(false);
    // An id is a ULID, so a name or a title can't pass as one.
    expect(liveEventSchema.safeParse({ kind: "tasks", id: "Hire Asha" }).success).toBe(false);
  });

  it("reads only well-formed events from the room", () => {
    expect(parseLiveMessage(JSON.stringify({ kind: "goals", id: ID }))).toEqual({
      kind: "goals",
      id: ID,
    });
    expect(parseLiveMessage("pong")).toBeNull();
    expect(parseLiveMessage("{")).toBeNull();
    expect(parseLiveMessage(new ArrayBuffer(2))).toBeNull();
    expect(parseLiveMessage(JSON.stringify({ kind: "goals" }))).toBeNull();
  });

  it("knows a ULID", () => {
    expect(isLiveId(ID)).toBe(true);
    expect(isLiveId(ID.toLowerCase())).toBe(false);
    expect(isLiveId(undefined)).toBe(false);
    expect(isLiveId("settings")).toBe(false);
  });
});
