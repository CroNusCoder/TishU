import { DEFAULT_TIME_ZONE } from "@tishu/shared";
import { describe, expect, it } from "vitest";
import {
  deviceTimeZone,
  SETUP_BLOCK_MESSAGES,
  suggestFromName,
  timeZoneOptions,
} from "@/lib/teams";

describe("new team form", () => {
  it("suggests an address and prefix the server accepts", () => {
    expect(suggestFromName("Kovai Labs")).toEqual({ slug: "kovai-labs", taskPrefix: "KOV" });
    expect(suggestFromName("Café Ünïcode!")).toEqual({ slug: "cafe-unicode", taskPrefix: "CAF" });
  });

  it("uses the device's timezone when the server knows it, and the default otherwise", () => {
    expect(deviceTimeZone(() => "Europe/Berlin")).toBe("Europe/Berlin");
    expect(deviceTimeZone(() => "Mars/Olympus")).toBe(DEFAULT_TIME_ZONE);
    expect(deviceTimeZone(() => undefined)).toBe(DEFAULT_TIME_ZONE);
    expect(
      deviceTimeZone(() => {
        throw new Error("no Intl");
      }),
    ).toBe(DEFAULT_TIME_ZONE);
  });

  it("keeps the chosen timezone in the list", () => {
    expect(timeZoneOptions("Asia/Kolkata")).toContain("Asia/Kolkata");
    expect(timeZoneOptions("UTC")).toContain("UTC");
  });

  it("has words for every reason a person can't start a team", () => {
    for (const message of Object.values(SETUP_BLOCK_MESSAGES))
      expect(message.length).toBeGreaterThan(20);
  });
});
