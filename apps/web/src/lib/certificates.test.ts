import QRCode from "qrcode";
import { describe, expect, it } from "vitest";
import { qrPath, suggestHandle } from "./certificates";

describe("portfolio address suggestions", () => {
  it("makes a lowercase, dashed address from a name", () => {
    expect(suggestHandle("Asha Rao")).toBe("asha-rao");
    expect(suggestHandle("  José   Álvarez ")).toBe("jose-alvarez");
    expect(suggestHandle("O'Neil_Smith")).toBe("oneil-smith");
  });

  it("pads short names and never returns something the server refuses", () => {
    expect(suggestHandle("Al")).toBe("al-portfolio");
    expect(suggestHandle("")).toBe("portfolio");
    expect(suggestHandle("李华")).toBe("portfolio");
    expect(suggestHandle("x".repeat(60))).toHaveLength(30);
  });
});

describe("QR codes", () => {
  it("draws one square per dark module, inside a quiet zone", () => {
    const url = "https://app.example.com/verify/AAAAAAAAAAAAAAAAAAAAAA";
    const { path, viewBox } = qrPath(url);
    const qr = QRCode.create(url, { errorCorrectionLevel: "M" });
    let dark = 0;
    for (let i = 0; i < qr.modules.size * qr.modules.size; i += 1) {
      if (qr.modules.data[i]) dark += 1;
    }
    expect(path.match(/M/g)).toHaveLength(dark);
    expect(viewBox).toBe(qr.modules.size + 8);
    // The top-left finder pattern starts right after the quiet zone.
    expect(path.startsWith("M4 4h1v1h-1z")).toBe(true);
  });
});
