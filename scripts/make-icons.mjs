// Draws the app icons from docs/design/logo-mark.png. Run once with `node scripts/make-icons.mjs` when the logo changes; the
// PNGs are committed. Uses the browser Playwright already has, so it adds no image library.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const SIZES = [
  // The logo is a black tile with the mark inside the maskable safe zone, so it fills each icon as it is.
  ["icon-192.png", 192],
  ["icon-512.png", 512],
  ["maskable-512.png", 512],
  ["apple-touch-icon.png", 180],
];

const logo = `data:image/png;base64,${readFileSync("docs/design/logo-mark.png").toString("base64")}`;
const browser = await chromium.launch();
const page = await browser.newPage();
mkdirSync("apps/web/public/icons", { recursive: true });

for (const [name, size] of SIZES) {
  const png = await page.evaluate(
    async ({ logo, size }) => {
      const image = new Image();
      image.src = logo;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const context = canvas.getContext("2d");
      context.imageSmoothingQuality = "high";
      context.drawImage(image, 0, 0, size, size);
      return canvas.toDataURL("image/png").split(",")[1];
    },
    { logo, size },
  );
  writeFileSync(`apps/web/public/icons/${name}`, Buffer.from(png, "base64"));
}
await browser.close();
