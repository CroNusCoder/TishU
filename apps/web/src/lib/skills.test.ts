import { describe, expect, it } from "vitest";
import { sameSkills, skillRefsOf } from "./skills";

describe("skill helpers", () => {
  it("sends ids for picked skills and names for new ones", () => {
    expect(skillRefsOf([{ id: "a", name: "React" }, { name: "Graph theory" }])).toEqual([
      { id: "a" },
      { name: "Graph theory" },
    ]);
  });

  it("compares lists without caring about order or case", () => {
    expect(
      sameSkills([{ name: "React" }, { name: "Go" }], [{ name: "go" }, { name: "react" }]),
    ).toBe(true);
    expect(sameSkills([{ name: "React" }], [{ name: "React" }, { name: "Go" }])).toBe(false);
    expect(sameSkills([{ name: "React" }], [{ name: "Vue" }])).toBe(false);
  });
});
