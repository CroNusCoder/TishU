import { describe, expect, it } from "vitest";
import { readLinks } from "./review";

describe("readLinks", () => {
  it("takes one https link per line, skipping blanks and repeats", () => {
    expect(readLinks("https://a.dev/1\n\n  https://a.dev/2  \r\nhttps://a.dev/1\n")).toEqual({
      good: ["https://a.dev/1", "https://a.dev/2"],
      bad: [],
    });
  });

  it("lists what the server would refuse", () => {
    expect(readLinks("http://a.dev\njavascript:alert(1)\nhttps://ok.dev")).toEqual({
      good: ["https://ok.dev"],
      bad: ["http://a.dev", "javascript:alert(1)"],
    });
  });

  it("is empty for an empty box", () => {
    expect(readLinks("  \n ")).toEqual({ good: [], bad: [] });
  });
});
