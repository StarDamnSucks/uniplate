import { describe, expect, it } from "vitest";
import { latestDueRetentionWindow } from "../log-retention-window";

describe("latestDueRetentionWindow", () => {
  it("东八区 12:00 应返回当天窗口", () => {
    expect(
      latestDueRetentionWindow(
        new Date("2026-12-21T04:00:00Z"),
        "Asia/Shanghai",
      ),
    ).toBe("2026-12-21");
  });

  it("东八区 02:59:59 时当天 03:00 尚未到达，应返回前一天窗口", () => {
    expect(
      latestDueRetentionWindow(
        new Date("2026-12-21T18:59:59Z"),
        "Asia/Shanghai",
      ),
    ).toBe("2026-12-21");
    expect(
      latestDueRetentionWindow(
        new Date("2026-12-21T19:00:00Z"),
        "Asia/Shanghai",
      ),
    ).toBe("2026-12-22");
  });

  it("UTC 时区应以 UTC 本地日期判断 03:00", () => {
    expect(
      latestDueRetentionWindow(new Date("2026-12-21T02:59:59Z"), "UTC"),
    ).toBe("2026-12-20");
    expect(
      latestDueRetentionWindow(new Date("2026-12-21T03:00:00Z"), "UTC"),
    ).toBe("2026-12-21");
  });

  it("跨月与跨年时前一天应按本地日历回退", () => {
    // 东八区 2027-01-01 02:00，最近一次 03:00 是 2026-12-31
    expect(
      latestDueRetentionWindow(
        new Date("2026-12-31T18:00:00Z"),
        "Asia/Shanghai",
      ),
    ).toBe("2026-12-31");
    // 东八区 2026-03-01 02:00，前一天为 2026-02-28
    expect(
      latestDueRetentionWindow(
        new Date("2026-02-28T18:00:00Z"),
        "Asia/Shanghai",
      ),
    ).toBe("2026-02-28");
  });
});
