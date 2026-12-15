import { describe, expect, it } from "vitest";

import { constantTimeEqual } from "../constant-time-equal";

describe("constantTimeEqual", () => {
  it("相同字符串返回 true", () => {
    expect(constantTimeEqual("csrf-token", "csrf-token")).toBe(true);
  });

  it("等长但内容不同返回 false", () => {
    expect(constantTimeEqual("csrf-token", "csrf-tokeN")).toBe(false);
  });

  it("长度不同返回 false 而不是抛错", () => {
    expect(constantTimeEqual("csrf-token", "csrf")).toBe(false);
    expect(constantTimeEqual("csrf", "csrf-token")).toBe(false);
  });

  it("空字符串与空字符串相等，与任意非空值不等", () => {
    expect(constantTimeEqual("", "")).toBe(true);
    expect(constantTimeEqual("", "x")).toBe(false);
  });

  it("按 UTF-8 字节比较多字节字符", () => {
    expect(constantTimeEqual("令牌", "令牌")).toBe(true);
    expect(constantTimeEqual("令牌", "令")).toBe(false);
  });
});
