import { describe, expect, it } from "vitest";

import { resolveWebVitalRoute } from "../web-vitals-route";

describe("resolveWebVitalRoute", () => {
  it("白名单内的页面路由原样保留", () => {
    expect(resolveWebVitalRoute("/auth/login")).toBe("/auth/login");
    expect(resolveWebVitalRoute("/dashboard/default")).toBe(
      "/dashboard/default",
    );
    expect(resolveWebVitalRoute("/system/logs/operation")).toBe(
      "/system/logs/operation",
    );
  });

  it("去掉查询串、哈希与末尾斜杠后再匹配", () => {
    expect(resolveWebVitalRoute("/system/users/?pageNum=2#top")).toBe(
      "/system/users",
    );
  });

  it("未知路径统一归入 /other，避免动态路径放大标签基数", () => {
    expect(resolveWebVitalRoute("/system/users/123")).toBe("/other");
    expect(resolveWebVitalRoute("/not-found")).toBe("/other");
    expect(resolveWebVitalRoute("/")).toBe("/other");
    expect(resolveWebVitalRoute("")).toBe("/other");
  });
});
