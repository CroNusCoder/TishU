// Prints the Lighthouse scores for the public page (step 1.18) from the JSON report, and fails below 90 for
// accessibility. Performance is reported, not enforced: a shared CI runner's timings vary too much to gate on.
import { readFileSync } from "node:fs";

const file = process.argv[2] ?? "tmp/lighthouse.json";
const report = JSON.parse(readFileSync(file, "utf8"));
const score = (id) => Math.round((report.categories[id]?.score ?? 0) * 100);
const metric = (id) => report.audits[id]?.displayValue ?? "n/a";

console.log(
  `Lighthouse ${report.lighthouseVersion}, ${report.configSettings.formFactor}, ${report.finalDisplayedUrl}`,
);
console.log(`  Performance:   ${score("performance")}`);
console.log(`  Accessibility: ${score("accessibility")}`);
for (const id of [
  "first-contentful-paint",
  "largest-contentful-paint",
  "total-blocking-time",
  "cumulative-layout-shift",
  "total-byte-weight",
]) {
  console.log(`  ${report.audits[id]?.title ?? id}: ${metric(id)}`);
}
const failed = Object.values(report.audits).filter(
  (audit) =>
    audit.score === 0 &&
    report.categories.accessibility.auditRefs.some((ref) => ref.id === audit.id),
);
for (const audit of failed) console.log(`  Accessibility issue: ${audit.title}`);
if (score("accessibility") < 90) process.exit(1);
