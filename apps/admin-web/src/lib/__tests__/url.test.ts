import { describe, expect, it } from "vitest";

import { isSafeInternalPath, toSafeInternalPath } from "../url";

describe("url safety", () => {
  it("接受站内绝对路径", () => {
    expect(isSafeInternalPath("/system/users")).toBe(true);
    expect(isSafeInternalPath("/dashboard/default?tab=1#top")).toBe(true);
  });

  it("拒绝协议、协议相对路径与反斜杠", () => {
    expect(isSafeInternalPath("javascript:alert(1)")).toBe(false);
    expect(isSafeInternalPath("https://evil.example")).toBe(false);
    expect(isSafeInternalPath("//evil.example")).toBe(false);
    expect(isSafeInternalPath("/\\evil.example")).toBe(false);
    expect(isSafeInternalPath("/foo\nbar")).toBe(false);
    expect(isSafeInternalPath("")).toBe(false);
  });

  it("非法路径回退到指定值", () => {
    expect(toSafeInternalPath("https://evil.example")).toBe("#");
    expect(toSafeInternalPath(null, "/")).toBe("/");
    expect(toSafeInternalPath("/ok")).toBe("/ok");
  });
});
