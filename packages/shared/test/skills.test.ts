import { describe, expect, it } from "vitest";
import {
  MAX_TASK_SKILLS,
  rankSuggestions,
  skillNameKey,
  skillRefsSchema,
  sortSkillCounts,
  suggestAssigneesQuerySchema,
} from "../src/skills";

const ID = "01JDZ8V4K2M3N4P5Q6R7S8T9V0";

describe("skill names", () => {
  it("tidies spaces and compares without case", () => {
    expect(skillRefsSchema.parse([{ name: "  React   Native " }])).toEqual([
      { name: "React Native" },
    ]);
    expect(skillNameKey("React  native")).toBe(skillNameKey("react Native"));
  });

  it("refuses empty or long names, more than five skills and unknown keys", () => {
    expect(skillRefsSchema.safeParse([{ name: "   " }]).success).toBe(false);
    expect(skillRefsSchema.safeParse([{ name: "x".repeat(41) }]).success).toBe(false);
    const six = Array.from({ length: MAX_TASK_SKILLS + 1 }, (_, i) => ({ name: `s${i}` }));
    expect(skillRefsSchema.safeParse(six).success).toBe(false);
    expect(skillRefsSchema.safeParse([{ id: ID, name: "x" }]).success).toBe(false);
    expect(skillRefsSchema.safeParse([{ id: "no spaces" }]).success).toBe(false);
  });
});

describe("rankSuggestions", () => {
  const person = (name: string, approved: number, openTasks: number) => ({
    memberId: name,
    name,
    approved,
    openTasks,
  });

  it("ranks by finished tasks in the skills, then by fewer open tasks, and keeps three", () => {
    const ranked = rankSuggestions([
      person("Asha", 2, 1),
      person("Bina", 5, 9),
      person("Chen", 2, 0),
      person("Dev", 1, 0),
      person("Esha", 0, 0),
    ]);
    expect(ranked.map((p) => p.name)).toEqual(["Bina", "Chen", "Asha"]);
  });

  it("leaves out people with no finished task in those skills", () => {
    expect(rankSuggestions([person("Esha", 0, 0)])).toEqual([]);
  });

  it("breaks a full tie by name so the order doesn't jump", () => {
    const ranked = rankSuggestions([person("Zed", 1, 1), person("Amy", 1, 1)]);
    expect(ranked.map((p) => p.name)).toEqual(["Amy", "Zed"]);
  });
});

describe("sortSkillCounts", () => {
  it("puts most finished first, then most first-time, then name", () => {
    const rows = sortSkillCounts([
      { name: "Writing", approved: 2, firstTime: 0 },
      { name: "Design", approved: 2, firstTime: 2 },
      { name: "Code", approved: 3, firstTime: 0 },
      { name: "Art", approved: 2, firstTime: 2 },
    ]);
    expect(rows.map((r) => r.name)).toEqual(["Code", "Art", "Design", "Writing"]);
  });
});

describe("suggestAssigneesQuerySchema", () => {
  it("reads a comma-separated list of skill ids", () => {
    expect(
      suggestAssigneesQuerySchema.parse({ projectId: ID, skillIds: `${ID},${ID}`, dueAt: "5" }),
    ).toEqual({ projectId: ID, skillIds: [ID, ID], dueAt: 5 });
    expect(suggestAssigneesQuerySchema.safeParse({ projectId: ID, skillIds: "" }).success).toBe(
      false,
    );
  });
});
