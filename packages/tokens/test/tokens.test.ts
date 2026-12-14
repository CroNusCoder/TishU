import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { contrast, dark, light, luminance, radius } from "../src/index";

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

describe("primary buttons (step 1.03a)", () => {
  it.each([
    ["light", light],
    ["dark", dark],
  ])("pass WCAG AA in %s mode, including on hover", (_name, colours) => {
    expect(contrast(colours.button, colours["button-foreground"])).toBeGreaterThanOrEqual(4.5);
    expect(contrast(colours["button-hover"], colours["button-foreground"])).toBeGreaterThanOrEqual(
      4.5,
    );
  });

  it.each([
    ["light", light],
    ["dark", dark],
  ])("are near-black or near-white, never pure, in %s mode", (_name, colours) => {
    expect(colours.button).not.toBe("#000000");
    expect(colours.button).not.toBe("#FFFFFF");
    expect(colours.button).toMatch(/^#[0-9A-F]{6}$/);
  });

  it("is near-black in light mode and near-white in dark mode", () => {
    expect(luminance(light.button)).toBeLessThan(0.03);
    expect(luminance(dark.button)).toBeGreaterThan(0.75);
  });

  it.each([
    ["light", light],
    ["dark", dark],
  ])("keeps the focus ring visible against the page in %s mode", (_name, colours) => {
    // The ring sits 2px outside the button, so it is seen against the page and cards.
    expect(contrast(colours.focus, colours.background)).toBeGreaterThanOrEqual(3);
    expect(contrast(colours.focus, colours.card)).toBeGreaterThanOrEqual(3);
  });
});

describe("contrast()", () => {
  it("matches WCAG's reference values", () => {
    expect(contrast("#000000", "#FFFFFF")).toBeCloseTo(21, 5);
    expect(contrast("#FFFFFF", "#FFFFFF")).toBeCloseTo(1, 5);
    expect(contrast("#767676", "#FFFFFF")).toBeCloseTo(4.54, 2);
  });
});
