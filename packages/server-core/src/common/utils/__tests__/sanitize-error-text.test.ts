/**
 * @file 错误文本脱敏单元测试
 */

import { describe, expect, it } from "vitest";
import { sanitizeErrorText } from "../sanitize-error-text";

describe("sanitizeErrorText", () => {
  it("应压缩换行与多余空白", () => {
    expect(sanitizeErrorText("line1\n\n  line2\t line3")).toBe(
      "line1 line2 line3",
    );
  });

  it("应替换绝对路径与反引号标识符", () => {
    const raw =
      "Invalid `prisma.sysUser.create()` invocation in /app/src/user.service.ts:12:5 " +
      "Unique constraint failed on the fields: (`username`)";

    const result = sanitizeErrorText(raw);

    expect(result).not.toContain("/app/src");
    expect(result).not.toContain("sysUser");
    expect(result).not.toContain("username");
    expect(result).toContain("<path>");
    expect(result).toContain("<identifier>");
  });

  it("应对 password/token 等键值打码", () => {
    const result = sanitizeErrorText(
      "connect failed password=secret123 token: abc.def authorization=Bearer xyz",
    );

    expect(result).not.toContain("secret123");
    expect(result).not.toContain("abc.def");
    expect(result).not.toContain("Bearer");
    expect(result).toContain("password=***");
    expect(result).toContain("token=***");
  });

  it("应与结构化脱敏共用键清单（cookie/openid/pwd/private_key）", () => {
    const result = sanitizeErrorText(
      "cookie=session=abc123; openid=o-123 unionid: u-123 pwd=hunter2 " +
        "private_key=-----BEGIN----- passwd: p@ss",
    );

    expect(result).not.toContain("abc123");
    expect(result).not.toContain("o-123");
    expect(result).not.toContain("u-123");
    expect(result).not.toContain("hunter2");
    expect(result).not.toContain("BEGIN");
    expect(result).not.toContain("p@ss");
  });

  it("应截断超长文本并追加省略号", () => {
    const result = sanitizeErrorText("x".repeat(500), 100);

    expect(result).toHaveLength(101);
    expect(result.endsWith("…")).toBe(true);
  });

  it("非字符串入参应返回空字符串", () => {
    expect(sanitizeErrorText(null)).toBe("");
    expect(sanitizeErrorText(undefined)).toBe("");
    expect(sanitizeErrorText(123)).toBe("");
    expect(sanitizeErrorText("")).toBe("");
  });

  it("不应破坏无敏感信息的普通文本", () => {
    expect(sanitizeErrorText("用户名已存在")).toBe("用户名已存在");
  });
});
