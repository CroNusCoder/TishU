import { describe, expect, it } from "vitest";
import {
  canMoveStatus,
  isHandedIn,
  MAX_SUBMISSION_LINKS,
  reviewTaskRequestSchema,
  type StatusMover,
  submissionLinkSchema,
  submitTaskRequestSchema,
  TASK_STATUSES,
  type TaskStatus,
} from "../src";

const worker: StatusMover = { works: true, reviews: false, needsReview: true };
const reviewer: StatusMover = { works: false, reviews: true, needsReview: true };
const both: StatusMover = { works: true, reviews: true, needsReview: true };
const outsider: StatusMover = { works: false, reviews: false, needsReview: true };
const noReviewWorker: StatusMover = { works: true, reviews: false, needsReview: false };

/** Every pair the member doing the work may make with a plain status change, when someone reviews it. */
const WORKER_ALLOWED = new Set([
  "todo>doing",
  "doing>todo",
  "changes_requested>doing",
  "changes_requested>todo",
]);

const pairs = TASK_STATUSES.flatMap((from) =>
  TASK_STATUSES.filter((to) => to !== from).map((to) => [from, to] as [TaskStatus, TaskStatus]),
);

describe("canMoveStatus", () => {
  it.each(pairs)("the member doing it, with a reviewer: %s to %s", (from, to) => {
    // Handing in and asking for changes have their own requests, so no plain move reaches them.
    expect(canMoveStatus(from, to, worker)).toBe(WORKER_ALLOWED.has(`${from}>${to}`));
  });

  it.each(pairs)("the reviewer: %s to %s", (from, to) => {
    expect(canMoveStatus(from, to, reviewer)).toBe(
      to !== "submitted" && to !== "changes_requested",
    );
    expect(canMoveStatus(from, to, both)).toBe(to !== "submitted" && to !== "changes_requested");
  });

  it.each(pairs)("without a reviewer, whoever works on it: %s to %s", (from, to) => {
    expect(canMoveStatus(from, to, noReviewWorker)).toBe(
      to !== "submitted" && to !== "changes_requested",
    );
  });

  it.each(pairs)("someone with no say: %s to %s", (from, to) => {
    expect(canMoveStatus(from, to, outsider)).toBe(false);
    expect(canMoveStatus(from, to, { ...outsider, needsReview: false })).toBe(false);
  });

  it("staying put is always allowed", () => {
    for (const status of TASK_STATUSES) expect(canMoveStatus(status, status, outsider)).toBe(true);
  });

  it("the member can't take back work waiting on the reviewer, or reopen accepted work", () => {
    expect(canMoveStatus("submitted", "doing", worker)).toBe(false);
    expect(canMoveStatus("done", "doing", worker)).toBe(false);
    expect(canMoveStatus("doing", "done", worker)).toBe(false);
  });
});

describe("isHandedIn", () => {
  it("is submitted and done only", () => {
    expect(TASK_STATUSES.filter(isHandedIn)).toEqual(["submitted", "done"]);
  });
});

describe("submission links", () => {
  it.each([
    "https://github.com/lab/repo/pull/4",
    "https://example.com",
    "https://docs.google.com/document/d/abc/edit?usp=sharing#heading=h.1",
    "HTTPS://EXAMPLE.COM/x",
  ])("takes %s", (link) => {
    expect(submissionLinkSchema.safeParse(link).success).toBe(true);
  });

  it.each([
    "http://example.com",
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "file:///etc/passwd",
    "https://user:pass@example.com",
    "https://@example.com",
    "https://",
    "https:///path",
    "https://exa mple.com",
    "https://example.com/a b",
    "https://example.com/\u0000",
    "//example.com",
    "example.com",
    `https://example.com/${"a".repeat(2000)}`,
  ])("refuses %s", (link) => {
    expect(submissionLinkSchema.safeParse(link).success).toBe(false);
  });
});

describe("submitTaskRequestSchema", () => {
  it("needs a note or a link", () => {
    expect(submitTaskRequestSchema.safeParse({}).success).toBe(false);
    expect(submitTaskRequestSchema.safeParse({ note: "   " }).success).toBe(false);
    expect(submitTaskRequestSchema.safeParse({ note: "Done" }).success).toBe(true);
    expect(submitTaskRequestSchema.safeParse({ links: ["https://a.dev"] }).success).toBe(true);
  });

  it(`takes ${MAX_SUBMISSION_LINKS} links at most`, () => {
    const links = Array.from({ length: MAX_SUBMISSION_LINKS + 1 }, (_, i) => `https://a.dev/${i}`);
    expect(submitTaskRequestSchema.safeParse({ links }).success).toBe(false);
    expect(submitTaskRequestSchema.safeParse({ links: links.slice(1) }).success).toBe(true);
  });

  it("refuses fields it doesn't know", () => {
    expect(submitTaskRequestSchema.safeParse({ note: "x", round: 1 }).success).toBe(false);
  });
});

describe("reviewTaskRequestSchema", () => {
  it("asking for changes needs a note, approving doesn't", () => {
    expect(reviewTaskRequestSchema.safeParse({ decision: "approved" }).success).toBe(true);
    expect(reviewTaskRequestSchema.safeParse({ decision: "changes_requested" }).success).toBe(
      false,
    );
    expect(
      reviewTaskRequestSchema.safeParse({ decision: "changes_requested", note: "Add tests" })
        .success,
    ).toBe(true);
    expect(reviewTaskRequestSchema.safeParse({ decision: "maybe" }).success).toBe(false);
  });
});
