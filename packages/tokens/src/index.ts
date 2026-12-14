// Values come from docs/design/. Dark values come from MainDark.dc.html.

export const light = {
  background: "#FBFBFA",
  foreground: "#37352F",
  card: "#FFFFFF",
  border: "#EBEBEA",
  control: "#C7C6C3",
  muted: "#F1F1EF",
  "muted-foreground": "#73726E",
  "secondary-foreground": "#55534E",
  primary: "#2B66C2",
  "primary-foreground": "#FFFFFF",
  // Step 1.03a: primary buttons are near-black in light mode. The brand blue stays for links, focus and status.
  button: "#22211E",
  "button-foreground": "#FFFFFF",
  "button-hover": "#3A3935",
  focus: "#2B66C2",
  accent: "#EBF2FC",
  link: "#2B66C2",
  "link-hover": "#1F539E",
  badge: "#B42318",
  danger: "#B42318",
  "danger-soft": "#FBEDEC",
  warn: "#B54708",
  "warn-soft": "#FBF0E4",
  ok: "#1F7A45",
  "ok-soft": "#EDF3EC",
  // Step 2.11: certificates and letters are sheets of paper, the same in both themes, so they print as they look.
  paper: "#FFFFFF",
  "paper-ink": "#1A1A1A",
  "paper-muted": "#5C5C5C",
  "paper-rule": "#D8D8D8",
  "paper-alert": "#B42318",
} as const;

export type ColorName = keyof typeof light;

export const dark: Record<ColorName, string> = {
  background: "#191919",
  foreground: "#E6E5E3",
  card: "#232323",
  border: "#333332",
  control: "#5C5B58",
  // Not in MainDark.dc.html, which has no such surface or text: derived to sit between card and border.
  muted: "#2C2C2B",
  "muted-foreground": "#A3A29E",
  "secondary-foreground": "#C4C3BF",
  primary: "#2F71CD",
  "primary-foreground": "#FFFFFF",
  // Near-white with near-black text in dark mode (1.03a).
  button: "#ECEBE8",
  "button-foreground": "#1A1A19",
  "button-hover": "#D4D3CF",
  focus: "#6EA8F0",
  accent: "#22344D",
  link: "#6EA8F0",
  "link-hover": "#9CC5F7",
  badge: "#C9372C",
  danger: "#F08A80",
  "danger-soft": "#3D2220",
  warn: "#EBA25E",
  "warn-soft": "#3B2A18",
  ok: "#72C793",
  "ok-soft": "#1D3325",
  // Step 2.11: certificates and letters are sheets of paper, the same in both themes, so they print as they look.
  paper: "#FFFFFF",
  "paper-ink": "#1A1A1A",
  "paper-muted": "#5C5C5C",
  "paper-rule": "#D8D8D8",
  "paper-alert": "#B42318",
};

export const radius = { xs: 4, sm: 6, md: 8, lg: 10 } as const;

export const spacing = {
  1: 4,
  1.5: 6,
  2: 8,
  2.5: 10,
  3: 12,
  3.5: 14,
  4: 16,
  5: 20,
  6: 24,
} as const;

export const type = {
  families: {
    sans: "Inter, system-ui, sans-serif",
    mono: "'JetBrains Mono', ui-monospace, monospace",
  },
  sizes: { tab: 11, xs: 12, sm: 13, base: 14, md: 15, lg: 20, stat: 26, title: 28 },
  weights: { regular: 400, medium: 500, semibold: 600, bold: 700 },
} as const;

/** WCAG 2.x relative luminance of a #RRGGBB colour. */
export function luminance(hex: string): number {
  const channel = (index: number) => {
    const value = Number.parseInt(hex.slice(1 + index * 2, 3 + index * 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
}

/** WCAG contrast ratio between two #RRGGBB colours, from 1 to 21. */
export function contrast(a: string, b: string): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (high + 0.05) / (low + 0.05);
}
