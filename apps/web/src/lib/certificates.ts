import { handleSchema } from "@tishu/shared";
import QRCode from "qrcode";

// Step 2.11 helpers that don't need the DOM.

/** A portfolio address to start from, made from their name. They can change it before turning the page on. */
export function suggestHandle(name: string) {
  const base = name
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 30);
  const handle = base.length >= 3 ? base : `${base}-portfolio`.replace(/^-/, "");
  return handleSchema.safeParse(handle).success ? handle : "portfolio";
}

/**
 * A QR code as one SVG path, with a four-module quiet zone. Drawn as an element, never as a markup string,
 * and computed here so nothing is fetched.
 */
export function qrPath(value: string) {
  const qr = QRCode.create(value, { errorCorrectionLevel: "M" });
  const size = qr.modules.size;
  let path = "";
  for (let row = 0; row < size; row += 1) {
    for (let col = 0; col < size; col += 1) {
      if (qr.modules.get(row, col)) path += `M${col + 4} ${row + 4}h1v1h-1z`;
    }
  }
  return { path, viewBox: size + 8 };
}
