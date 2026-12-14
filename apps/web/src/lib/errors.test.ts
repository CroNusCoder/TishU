import { ApiError } from "@tishu/shared";
import { describe, expect, it } from "vitest";
import { errorReference, errorText } from "./errors";

describe("errorText", () => {
  it("uses the server's plain words when it gave some", () => {
    const error = new ApiError(409, "handle_taken", "That address is taken.", "ab12cd34");
    expect(errorText(error, "Couldn't save that.")).toBe("That address is taken.");
    expect(errorReference(error)).toBe("ab12cd34");
  });
  it("falls back to the screen's own sentence otherwise", () => {
    expect(errorText(new TypeError("Failed to fetch"), "Couldn't load your tasks.")).toBe(
      "Couldn't load your tasks.",
    );
    expect(errorText(new ApiError(500, "unknown"), "Try again.")).toBe("Try again.");
    expect(errorReference(new TypeError("offline"))).toBeNull();
  });
});
