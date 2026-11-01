import { describe, expect, it } from "vitest";
import { fillPrompt, promptVariables, splitPrompt } from "../src/index";

describe("prompt variables", () => {
  it("finds each one in order", () => {
    expect(promptVariables("Create {count} questions on {topic}.")).toEqual(["count", "topic"]);
  });

  it("lists a repeated variable once", () => {
    expect(promptVariables("{topic} and {count} and {topic}")).toEqual(["topic", "count"]);
  });

  it("treats an unclosed brace as plain text", () => {
    expect(promptVariables("Create {count questions")).toEqual([]);
    expect(promptVariables("Create {count} and {topic")).toEqual(["count"]);
    expect(promptVariables("closed} only")).toEqual([]);
  });

  it("takes the innermost of nested braces", () => {
    expect(promptVariables("{a{b}}")).toEqual(["b"]);
    expect(promptVariables("{{name}}")).toEqual(["name"]);
    expect(promptVariables("{a {b} c}")).toEqual(["b"]);
  });

  it("ignores empty braces", () => {
    expect(promptVariables("{} and { } and {x}")).toEqual(["x"]);
  });

  it("allows spaces and trims them", () => {
    expect(promptVariables("{student name} and { topic }")).toEqual(["student name", "topic"]);
  });

  it("leaves JSON, code and anything across lines alone", () => {
    expect(promptVariables('{"count": 5}')).toEqual([]);
    expect(promptVariables("{a: 1}")).toEqual([]);
    expect(promptVariables("{\n  x\n}")).toEqual([]);
    expect(promptVariables(`{${"x".repeat(61)}}`)).toEqual([]);
  });
});

describe("splitting a prompt", () => {
  it("gives back exactly the text it was given", () => {
    for (const body of ["Hi {a} and {b}!", "{a}", "plain", "{a{b}}", "{ x } {", ""]) {
      expect(
        splitPrompt(body)
          .map((s) => s.text)
          .join(""),
      ).toBe(body);
    }
  });

  it("marks the variables", () => {
    expect(splitPrompt("Hi {a}!")).toEqual([
      { text: "Hi " },
      { text: "{a}", variable: "a" },
      { text: "!" },
    ]);
  });
});

describe("filling in", () => {
  it("replaces every copy", () => {
    expect(fillPrompt("{t} then {t} and {c}", { t: "Loops", c: "5" })).toBe(
      "Loops then Loops and 5",
    );
  });

  it("keeps a blank visible when it's empty", () => {
    expect(fillPrompt("{t} and {c}", { t: "Loops", c: "" })).toBe("Loops and {c}");
  });

  it("matches a trimmed name", () => {
    expect(fillPrompt("{ t }", { t: "x" })).toBe("x");
  });

  it("doesn't fill in text that a value happens to contain", () => {
    expect(fillPrompt("{a} {b}", { a: "{b}", b: "x" })).toBe("{b} x");
  });
});
