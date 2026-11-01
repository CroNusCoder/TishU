/** iPhones, and iPads, which call themselves Macs but have a touch screen. */
export function isIos(userAgent: string, maxTouchPoints: number) {
  return /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
}

/** Only Safari's Share menu is sure to offer Add to Home Screen, and only there does push work later (tech-plan §7). */
export function isIosSafari(userAgent: string, maxTouchPoints: number) {
  return isIos(userAgent, maxTouchPoints) && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(userAgent);
}

/** Already running as an installed app. iPhones report it their own way. */
export function isStandalone(displayModeStandalone: boolean, iosStandalone: boolean | undefined) {
  return displayModeStandalone || iosStandalone === true;
}
