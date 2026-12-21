/**
 * @file Redis key 契约测试
 *
 * contracts 包没有独立的测试运行器；seed 包已依赖 `@uniplate/contracts`
 * 并在 CI 中执行 vitest，因此在这里校验 key 的命名空间与唯一性，
 * 防止业务代码里再次出现裸 key 字面量。
 */
import { describe, expect, it } from "vitest";
import { REDIS_KEYS, REDIS_KEY_PATTERNS } from "@uniplate/contracts";

/** 允许的顶层命名空间（新增域时同步扩展） */
const NAMESPACES = new Set([
  "auth",
  "perm",
  "cache",
  "log",
  "metrics",
  "throttle",
  "idem",
]);

describe("REDIS_KEYS 契约", () => {
  const entries = Object.entries(REDIS_KEYS);

  it("所有 key 都带项目命名空间", () => {
    for (const [name, key] of entries) {
      expect(key, name).toContain(":");
      expect(key, name).toMatch(/^[a-z][a-z0-9-]*(?::[a-z0-9][a-z0-9._-]*)*:?$/);
      expect(NAMESPACES.has(key.split(":")[0] ?? ""), `${name}: ${key}`).toBe(true);
    }
  });

  it("key 前缀不重复", () => {
    const seen = new Map<string, string>();
    for (const [name, key] of entries) {
      expect(seen.get(key), `${name} 与 ${seen.get(key)} 重复: ${key}`).toBeUndefined();
      seen.set(key, name);
    }
  });

  it("SCAN 模式由契约 key 派生", () => {
    const keyValues = Object.values(REDIS_KEYS);
    for (const [name, pattern] of Object.entries(REDIS_KEY_PATTERNS)) {
      expect(
        keyValues.some((key) => pattern.startsWith(key)),
        `${name}: ${pattern}`,
      ).toBe(true);
    }
  });

  it("不再声明 CSRF 服务端副本 key", () => {
    expect(Object.keys(REDIS_KEYS)).not.toContain("AUTH_CSRF");
    expect(Object.values(REDIS_KEYS).some((key) => key.startsWith("csrf:"))).toBe(
      false,
    );
  });

  it("幂等键使用独立 idem: 命名空间", () => {
    expect(REDIS_KEYS.IDEMPOTENCY).toBe("idem:");
  });
});
