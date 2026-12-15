import { findMentionIds, type TaskDraft } from "@tishu/shared";
import { describe, expect, it } from "vitest";
import { askCommentText, draftChanges, speechRecognizer, transcriptOf } from "./ai";

const draft = (over: Partial<TaskDraft> = {}): TaskDraft => ({
  title: "Fix the login bug",
  assigneeId: null,
  projectId: null,
  day: null,
  time: null,
  priority: null,
  skills: [],
  checklist: [],
  unsure: [],
  ...over,
});

describe("draftChanges", () => {
  it("fills what the sentence gave", () => {
    const changes = draftChanges(
      draft({
        assigneeId: "m1",
        projectId: "p1",
        day: "2026-12-18",
        time: "17:00",
        priority: "high",
        skills: [{ id: "s1", name: "React" }],
        checklist: ["Reproduce it", "Write a test"],
      }),
    );
    expect(changes).toMatchObject({
      title: "Fix the login bug",
      assigneeId: "m1",
      projectId: "p1",
      day: "2026-12-18",
      time: "17:00",
      priority: "high",
      skills: [{ id: "s1", name: "React" }],
      checklist: ["Reproduce it", "Write a test"],
    });
    expect(changes.unsure.size).toBe(0);
  });

  it("keeps the form's defaults for fields the sentence didn't mention", () => {
    const changes = draftChanges(draft());
    expect(changes.assigneeId).toBeUndefined();
    expect(changes.projectId).toBeUndefined();
    expect(changes.priority).toBeUndefined();
    expect(changes.skills).toBeUndefined();
    expect(changes.day).toBe("");
  });

  it("clears and marks an assignee the AI wasn't sure of", () => {
    const changes = draftChanges(draft({ unsure: ["assignee", "due"] }));
    expect(changes.assigneeId).toBeNull();
    expect([...changes.unsure].sort()).toEqual(["assignee", "due"]);
  });

  it("ignores a time with no day", () => {
    expect(draftChanges(draft({ time: "09:00" })).time).toBeUndefined();
  });
});

describe("speech", () => {
  it("finds the prefixed recognizer, or none", () => {
    class Webkit {}
    expect(speechRecognizer({ webkitSpeechRecognition: Webkit })).toBe(Webkit);
    expect(speechRecognizer({})).toBeNull();
  });

  it("joins what was heard", () => {
    expect(
      transcriptOf([[{ transcript: " Ravi fixes " }], [{ transcript: "the login  bug" }]]),
    ).toBe("Ravi fixes the login bug");
  });
});

describe("asking a person (step 4.06)", () => {
  it("the comment mentions the reviewer by name, so they're notified", () => {
    const text = askCommentText("Asha Rao", "Can I deploy on Friday?");
    expect(text).toBe("@Asha Rao Can I deploy on Friday?");
    expect(
      findMentionIds(text, [
        { id: "m1", name: "Asha Rao" },
        { id: "m2", name: "Asha" },
      ]),
    ).toEqual(["m1"]);
  });
});
