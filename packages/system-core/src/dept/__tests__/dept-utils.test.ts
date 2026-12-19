/**
 * @file 部门树工具函数单元测试
 */

import { lockDeptTree, normalizeAncestors } from "../dept-utils";

/** 提取 Prisma 模板 SQL 文本 */
function sqlText(call: unknown[] | undefined): string {
  const template = call?.[0] as string[] | { strings?: string[] } | undefined;
  if (Array.isArray(template)) return template.join(" ");
  return template?.strings?.join(" ") ?? "";
}

describe("dept-utils", () => {
  it("normalizeAncestors 应清理前导零与非法片段", () => {
    expect(normalizeAncestors("007, 8,,x")).toBe("7,8");
    expect(normalizeAncestors(null)).toBe("0");
    expect(normalizeAncestors("x")).toBe("0");
  });

  it("获取部门锁前应先设置 lock_timeout", async () => {
    const $queryRaw = vi.fn().mockResolvedValue([]);

    await lockDeptTree({ $queryRaw } as never);

    expect($queryRaw).toHaveBeenCalledTimes(2);
    const timeoutSql = sqlText($queryRaw.mock.calls[0]);
    const lockSql = sqlText($queryRaw.mock.calls[1]);
    expect(timeoutSql).toContain("set_config");
    expect(timeoutSql).toContain("lock_timeout");
    expect(lockSql).toContain("pg_advisory_xact_lock");
  });
});
