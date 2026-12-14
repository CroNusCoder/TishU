import type { GuideSummary } from "@tishu/shared";
import { describe, expect, it } from "vitest";
import { groupGuides, sizeText } from "@/lib/guides";

const guide = (title: string, projectId: string | null, projectName: string | null) =>
  ({
    id: title,
    title,
    projectId,
    projectName,
    version: 1,
    updatedAt: 0,
    updatedByName: "Owner",
  }) satisfies GuideSummary;

const guides = [
  guide("Deploy the app", "p2", "Website"),
  guide("Write a blog post", "p1", "Content"),
  guide("Review a pull request", null, null),
  guide("Edit a video", "p1", "Content"),
];

describe("the guide library (step 1.12)", () => {
  it("groups by project: the whole team's first, then projects by name", () => {
    expect(groupGuides(guides).map((g) => [g.name, g.guides.map((x) => x.title)])).toEqual([
      ["Whole team", ["Review a pull request"]],
      ["Content", ["Write a blog post", "Edit a video"]],
      ["Website", ["Deploy the app"]],
    ]);
  });

  it("searches titles by every word, in any order and case", () => {
    expect(groupGuides(guides, "POST blog").flatMap((g) => g.guides.map((x) => x.title))).toEqual([
      "Write a blog post",
    ]);
    expect(groupGuides(guides, "  ")).toHaveLength(3);
    expect(groupGuides(guides, "nothing like this")).toEqual([]);
  });

  it("shows sizes in whole KB, rounding up", () => {
    expect(sizeText(0)).toBe("0 KB of 100 KB");
    expect(sizeText(1)).toBe("1 KB of 100 KB");
    expect(sizeText(100 * 1024)).toBe("100 KB of 100 KB");
  });
});
