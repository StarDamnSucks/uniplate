import { cn, getInitials, formatDateTime } from "../utils";

describe("cn", () => {
  it("合并单个 class", () => {
    expect(cn("foo")).toBe("foo");
  });

  it("合并多个 class", () => {
    const result = cn("foo", "bar");
    expect(result).toContain("foo");
    expect(result).toContain("bar");
  });

  it("处理条件 class", () => {
    const shouldInclude = false;
    expect(cn("foo", shouldInclude && "bar", "baz")).toBe("foo baz");
  });

  it("合并冲突的 Tailwind class", () => {
    const result = cn("p-4", "p-2");
    expect(result).toBe("p-2");
  });
});

describe("getInitials", () => {
  it("提取两个单词的首字母", () => {
    expect(getInitials("John Doe")).toBe("JD");
  });

  it("提取单个单词的首字母", () => {
    expect(getInitials("Admin")).toBe("A");
  });

  it("空字符串返回 ?", () => {
    expect(getInitials("")).toBe("?");
  });

  it("非字符串返回 ?", () => {
    expect(getInitials(null as any)).toBe("?");
  });

  it("支持自定义最大单词数", () => {
    expect(getInitials("A B C D", 3)).toBe("ABC");
  });
});

describe("formatDateTime", () => {
  it("格式化有效日期", () => {
    const result = formatDateTime("2026-06-30T12:00:00.000Z");
    expect(result).toContain("2026");
    expect(result).not.toBe("-");
  });

  it("空字符串返回 -", () => {
    expect(formatDateTime("")).toBe("-");
  });

  it("无效日期返回原字符串", () => {
    expect(formatDateTime("invalid")).toBe("invalid");
  });
});
