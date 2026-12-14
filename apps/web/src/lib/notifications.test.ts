import type { NotificationItem } from "@tishu/shared";
import { describe, expect, it } from "vitest";
import { timeLabel } from "./notifications";

const item = (
  createdAt: number,
  kind: NotificationItem["kind"] = "assigned",
): NotificationItem => ({
  id: "n",
  kind,
  title: "Admin",
  body: null,
  link: null,
  readAt: null,
  createdAt,
});

describe("when a notification came", () => {
  // 09:00 on 11 June in India; 23:30 on 10 June in New York.
  const now = Date.UTC(2026, 5, 11, 3, 30);

  it("reads the day in the team's timezone", () => {
    const at = Date.UTC(2026, 5, 10, 22, 0); // 03:30 on the 11th in India, 18:00 on the 10th in New York.
    expect(timeLabel(item(at), now, "Asia/Kolkata")).toBe("3:30 AM");
    expect(timeLabel(item(at), now, "America/New_York")).toBe("6:00 PM");
  });

  it("gives yesterday's weekday, then the date, and marks the daily summary", () => {
    expect(timeLabel(item(Date.UTC(2026, 5, 10, 6, 0)), now, "Asia/Kolkata")).toBe("Wed 11:30 AM");
    expect(timeLabel(item(Date.UTC(2026, 5, 8, 6, 0)), now, "Asia/Kolkata")).toBe("Mon 8 Jun");
    expect(timeLabel(item(Date.UTC(2026, 5, 11, 2, 0), "summary"), now, "Asia/Kolkata")).toBe(
      "7:30 AM · daily summary",
    );
  });
});
