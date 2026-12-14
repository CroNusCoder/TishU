import { describe, expect, it } from "vitest";
import { fillPrompt, promptVariables, splitPrompt } from "./prompts";

const join = (body: string) =>
  splitPrompt(body)
    .map((s) => s.text)
    .join("");

describe("prompt variables", () => {
  it("finds each {name} once, in the order it first appears", () => {
    expect(promptVariables("Write {count} posts on {topic}. Keep {topic} simple.")).toEqual([
      "count",
      "topic",
    ]);
  });

  it("a repeated variable is filled everywhere it appears", () => {
    expect(fillPrompt("{a} and {a} and {b}", { a: "x", b: "y" })).toBe("x and x and y");
  });

  it("trims spaces inside the braces", () => {
    expect(promptVariables("{ topic } and {topic}")).toEqual(["topic"]);
  });

  it("an unclosed brace is plain text, and later variables still count", () => {
    expect(promptVariables("Start {topic and then {count}")).toEqual(["count"]);
    expect(promptVariables("Ends with {topic")).toEqual([]);
    expect(promptVariables("A stray } and {x}")).toEqual(["x"]);
  });

  it("nested braces: only the innermost pair is a variable", () => {
    expect(promptVariables("{outer {inner} rest}")).toEqual(["inner"]);
    expect(fillPrompt("{a{b}}", { b: "B" })).toBe("{aB}");
  });

  it("JSON, code and multi-line braces aren't blanks to fill in", () => {
    expect(promptVariables('Return {"name": "x"} as JSON')).toEqual([]);
    expect(promptVariables("key: {a: 1}")).toEqual([]);
    expect(promptVariables("{line one\nline two}")).toEqual([]);
    expect(promptVariables("{}")).toEqual([]);
    expect(promptVariables("{   }")).toEqual([]);
    expect(promptVariables(`{${"x".repeat(61)}}`)).toEqual([]);
  });

  it("splitting and joining gives the prompt back unchanged", () => {
    for (const body of ["", "plain", "{a}", "x {a} y {b}{c} z", "{a{b}}", "{open", "} {x} {"]) {
      expect(join(body)).toBe(body);
    }
  });

  it("a blank left empty keeps its {name}, so the gap is visible", () => {
    expect(fillPrompt("Hi {name}, about {topic}", { name: "Asha", topic: "" })).toBe(
      "Hi Asha, about {topic}",
    );
  });

  it("filled text containing braces isn't parsed again", () => {
    expect(fillPrompt("{a} {b}", { a: "{b}", b: "B" })).toBe("{b} B");
  });
});
