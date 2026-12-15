import { describe, expect, it } from "vitest";
import {
  createViewRequestSchema,
  likePattern,
  paletteQuerySchema,
  readViewFilters,
  updateViewRequestSchema,
  VIEW_NAME_MAX,
} from "../src";

const ID = "01JABCDEFGHJKMNPQRSTVWXYZ0";

describe("saved views", () => {
  it("takes a name, filters and a layout, and is personal unless shared", () => {
    const parsed = createViewRequestSchema.parse({
      name: "  My overdue  ",
      filters: { due: "overdue", personId: "nobody" },
      layout: "list",
    });
    expect(parsed).toEqual({
      name: "My overdue",
      filters: { due: "overdue", personId: "nobody" },
      layout: "list",
      shared: false,
    });
  });

  it("refuses an empty or long name, unknown filters and odd ids", () => {
    const base = { filters: {}, layout: "board" };
    expect(createViewRequestSchema.safeParse({ ...base, name: " " }).success).toBe(false);
    expect(
      createViewRequestSchema.safeParse({ ...base, name: "x".repeat(VIEW_NAME_MAX + 1) }).success,
    ).toBe(false);
    expect(
      createViewRequestSchema.safeParse({ ...base, name: "x", filters: { owner: "me" } }).success,
    ).toBe(false);
    expect(
      createViewRequestSchema.safeParse({ ...base, name: "x", filters: { projectId: "1; drop" } })
        .success,
    ).toBe(false);
    expect(
      createViewRequestSchema.safeParse({ ...base, name: "x", filters: { status: "blocked" } })
        .success,
    ).toBe(false);
  });

  it("needs something to change", () => {
    expect(updateViewRequestSchema.safeParse({}).success).toBe(false);
    expect(updateViewRequestSchema.safeParse({ shared: true }).success).toBe(true);
  });

  it("reads stored filters leniently, keeping only what still fits", () => {
    expect(readViewFilters({ projectId: ID, status: "blocked", due: "today", extra: 1 })).toEqual({
      projectId: ID,
      due: "today",
    });
    expect(readViewFilters("nonsense")).toEqual({});
    expect(readViewFilters(null)).toEqual({});
  });
});

describe("the palette", () => {
  it("needs something typed, and not too much", () => {
    expect(paletteQuerySchema.safeParse({ q: "  " }).success).toBe(false);
    expect(paletteQuerySchema.safeParse({ q: "x".repeat(101) }).success).toBe(false);
    expect(paletteQuerySchema.parse({ q: " kov-4 " })).toEqual({ q: "kov-4" });
  });

  it("matches names containing the text, with LIKE's wildcards taken literally", () => {
    expect(likePattern("Coding")).toBe("%coding%");
    expect(likePattern("50%_off\\")).toBe("%50\\%\\_off\\\\%");
  });
});
