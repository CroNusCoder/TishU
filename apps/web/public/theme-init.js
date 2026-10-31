/* global localStorage, window, document */
// Runs before first paint so a saved dark theme never flashes light. Keep the key in sync with src/lib/theme.ts.
(function () {
  var pref = "system";
  try {
    pref = localStorage.getItem("tishu-theme") || "system";
  } catch {
    // Storage can be blocked; fall back to the device setting.
  }
  var dark =
    pref === "dark" ||
    (pref !== "light" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
})();
