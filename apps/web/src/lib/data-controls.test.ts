import { describe, expect, it } from "vitest";
import { formatBytes } from "./data-controls";

describe("formatBytes", () => {
  it("reads like a person would say it", () => {
    expect(formatBytes(0)).toBe("0 bytes");
    expect(formatBytes(1023)).toBe("1023 bytes");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(12 * 1024 * 1024 + 400_000)).toBe("12 MB");
    expect(formatBytes(3 * 1024 ** 3)).toBe("3.0 GB");
    expect(formatBytes(5 * 1024 ** 4)).toBe("5120 GB");
  });
});
