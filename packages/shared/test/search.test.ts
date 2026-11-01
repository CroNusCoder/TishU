import { describe, expect, it } from "vitest";
import { highlightMatches, searchTokens } from "../src/index";

describe("search words", () => {
  it("keeps only letters and numbers, in lower case", () => {
    expect(searchTokens("Draft 20 MCQs!")).toEqual(["draft", "20", "mcqs"]);
    expect(searchTokens('mcq" OR text:"x"*')).toEqual(["mcq", "or", "text", "x"]);
    expect(searchTokens("  ***  ")).toEqual([]);
  });

  it("keeps other languages whole, marks included", () => {
    expect(searchTokens("தமிழ் lesson")).toEqual(["தமிழ்", "lesson"]);
  });

  it("stops at 8 words", () => {
    expect(searchTokens("a b c d e f g h i j")).toHaveLength(8);
  });
});

describe("highlighting", () => {
  it("marks the part of a word that matched", () => {
    expect(highlightMatches("Draft 20 MCQs for Python", ["mcq"])).toEqual([
      { text: "Draft 20 ", match: false },
      { text: "MCQ", match: true },
      { text: "s for Python", match: false },
    ]);
  });

  it("only at the start of a word, as the search matches", () => {
    expect(highlightMatches("mcq amcq", ["mcq"])).toEqual([
      { text: "mcq", match: true },
      { text: " amcq", match: false },
    ]);
  });

  it("across a filename's parts", () => {
    const parts = highlightMatches("python-basics-mcq-draft.pdf", ["mcq"]);
    expect(parts.filter((p) => p.match).map((p) => p.text)).toEqual(["mcq"]);
  });

  it("several words, and the longest wins", () => {
    const parts = highlightMatches("mcqs and mcq", ["mcq", "mcqs"]);
    expect(parts.filter((p) => p.match).map((p) => p.text)).toEqual(["mcqs", "mcq"]);
  });

  it("gives back exactly the text it was given", () => {
    for (const text of ["", "plain", "<b>mcq</b> & more", "x mcq y mcq"]) {
      expect(
        highlightMatches(text, ["mcq"])
          .map((p) => p.text)
          .join(""),
      ).toBe(text);
    }
  });

  it("marks nothing with no words", () => {
    expect(highlightMatches("mcq", [])).toEqual([{ text: "mcq", match: false }]);
    expect(highlightMatches("", [])).toEqual([]);
  });
});
