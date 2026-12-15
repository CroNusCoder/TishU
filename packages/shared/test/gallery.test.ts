import { describe, expect, it } from "vitest";
import { galleryCopySchema, makeScrubber, nameParts, personTerms } from "../src/gallery";

const scrub = makeScrubber({
  people: ["Asha Rao", "Vikram Singh"],
  projects: ["Coding Lab", "Moonbeam"],
  team: ["Kovalam Labs"],
});

describe("the gallery's public copy", () => {
  it("hides people, projects and the team, in any case, as whole words", () => {
    expect(scrub("Ask Asha Rao, then asha, then VIKRAM.")).toBe(
      "Ask [person], then [person], then [person].",
    );
    expect(scrub("Ship Moonbeam for Kovalam Labs from the coding lab")).toBe(
      "Ship [project] for [team] from the [project]",
    );
    // Part of a longer word is left alone.
    expect(scrub("Ashamed raoul moonbeams")).toBe("Ashamed raoul moonbeams");
  });

  it("drops links, emails, phone numbers and mentions, keeping link text", () => {
    expect(
      scrub(
        "See [the doc](https://docs.example.com/x) or https://intra.net/a, mail a.b@example.com, call +91 98765 43210, ping @vik ![logo](/f/abc)",
      ),
    ).toBe("See the doc or [link], mail [email], call [number], ping [person] ");
    // A date is not a phone number.
    expect(scrub("Due 2026-12-15")).toBe("Due 2026-12-15");
  });

  it("splits names into parts and skips parts too short to tell apart", () => {
    expect(personTerms(["Asha Rao"])).toEqual(["Asha Rao", "Asha", "Rao"]);
    expect(makeScrubber({ people: ["Al B"], projects: [], team: [] })("Al went to B")).toBe(
      "Al went to B",
    );
  });

  it("hides the distinctive words of project and team names, not common ones", () => {
    const named = makeScrubber({
      people: [],
      projects: ["Project Nightjar"],
      team: ["Zephyrine Works"],
    });
    expect(named("Read the Nightjar brief; Zephyrine onboarding works like a project")).toBe(
      "Read the [project] brief; [team] onboarding works like a project",
    );
    expect(nameParts(["Website Redesign", "Coding Lab"])).toEqual(["Redesign", "Coding"]);
  });

  it("allows no ids or extra fields in the public copy", () => {
    const copy = {
      title: "Week one",
      category: "onboarding",
      summary: "First week",
      kind: "template",
      steps: [{ dayOffset: 0, title: "Hello", description: null, checklist: [], guide: null }],
    };
    expect(galleryCopySchema.safeParse(copy).success).toBe(true);
    expect(galleryCopySchema.safeParse({ ...copy, teamId: "x" }).success).toBe(false);
    expect(
      galleryCopySchema.safeParse({ ...copy, steps: [{ ...copy.steps[0], guideId: "x" }] }).success,
    ).toBe(false);
  });
});
