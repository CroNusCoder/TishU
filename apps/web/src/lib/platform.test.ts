import { describe, expect, it } from "vitest";
import { isIos, isIosSafari, isStandalone } from "./platform";

const IPHONE_SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const IPHONE_CHROME =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0 Mobile/15E148 Safari/604.1";
const IPAD_DESKTOP_MODE =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const ANDROID_CHROME =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36";

describe("telling phones apart", () => {
  it("knows an iPhone", () => {
    expect(isIos(IPHONE_SAFARI, 5)).toBe(true);
    expect(isIosSafari(IPHONE_SAFARI, 5)).toBe(true);
  });

  it("knows an iPad pretending to be a Mac, by its touch screen", () => {
    expect(isIos(IPAD_DESKTOP_MODE, 5)).toBe(true);
    expect(isIos(IPAD_DESKTOP_MODE, 0)).toBe(false);
  });

  it("knows other browsers on an iPhone aren't Safari", () => {
    expect(isIos(IPHONE_CHROME, 5)).toBe(true);
    expect(isIosSafari(IPHONE_CHROME, 5)).toBe(false);
  });

  it("isn't fooled by Android", () => {
    expect(isIos(ANDROID_CHROME, 5)).toBe(false);
  });
});

describe("telling whether it's installed", () => {
  it("accepts either signal", () => {
    expect(isStandalone(true, undefined)).toBe(true);
    expect(isStandalone(false, true)).toBe(true);
    expect(isStandalone(false, false)).toBe(false);
    expect(isStandalone(false, undefined)).toBe(false);
  });
});
