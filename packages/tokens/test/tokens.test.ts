import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { dark, light, radius } from "../src/index";

const css = readFileSync(new URL("../tokens.css", import.meta.url), "utf8");

const blockFor = (selector: string) => {
  const start = css.indexOf(selector);
  return css.slice(start, css.indexOf("}", start));
};

describe("tokens.css", () => {
  it.each([
    ["light", '[data-theme="light"]', light],
    ["dark", '[data-theme="dark"]', dark],
  ])("has every %s colour with the same value", (_name, selector, colours) => {
    const block = blockFor(selector);
    for (const [name, value] of Object.entries(colours)) {
      expect(block).toContain(`--${name}: ${value.toLowerCase()};`);
    }
  });

  it("exposes every colour to Tailwind", () => {
    for (const name of Object.keys(light)) {
      expect(css).toContain(`--color-${name}: var(--${name});`);
    }
  });

  it("exposes the radius scale to Tailwind", () => {
    for (const [name, value] of Object.entries(radius)) {
      expect(css).toContain(`--radius-${name}: ${value}px;`);
    }
  });

  it("uses the guide's light palette", () => {
    expect(light).toMatchObject({
      background: "#FBFBFA",
      card: "#FFFFFF",
      foreground: "#37352F",
      "muted-foreground": "#73726E",
      border: "#EBEBEA",
      primary: "#2B66C2",
      danger: "#B42318",
      "danger-soft": "#FBEDEC",
      warn: "#B54708",
      "warn-soft": "#FBF0E4",
      ok: "#1F7A45",
      "ok-soft": "#EDF3EC",
    });
  });
});
