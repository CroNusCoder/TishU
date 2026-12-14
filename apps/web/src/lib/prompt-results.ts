import type { PromptResults, PromptSummary } from "@tishu/shared";

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/** One plain line about how a version has done in review (step 2.05). */
export function resultsLine(results: PromptResults) {
  if (results.used === 0) return "Not used in a task yet";
  const parts = [
    `Used in ${plural(results.used, "task")}`,
    `${results.approved} approved, ${results.firstTime} first time`,
  ];
  if (results.medianRounds !== null) {
    parts.push(
      `usually ${results.medianRounds} ${results.medianRounds === 1 ? "round" : "rounds"}`,
    );
  }
  if (results.tooFew) parts.push("too few to judge");
  return parts.join(" · ");
}

/** "80% approved first time", or nothing while there are too few tasks to say. */
export function firstTimeLabel(rate: number | null) {
  return rate === null ? null : `${Math.round(rate * 100)}% approved first time`;
}

export type PromptSort = "title" | "firstTime";

/** By title, or by first-time approval with the best first; prompts too new to judge go last, by title. */
export function sortPrompts(prompts: PromptSummary[], sort: PromptSort) {
  if (sort === "title") return prompts;
  return [...prompts].sort((a, b) => {
    if (a.firstTimeRate === b.firstTimeRate) return a.title.localeCompare(b.title);
    if (a.firstTimeRate === null) return 1;
    if (b.firstTimeRate === null) return -1;
    return b.firstTimeRate - a.firstTimeRate;
  });
}
