/**
 * @file 用户注销匿名化工具单元测试
 */

import {
  ANONYMIZED_NICKNAME,
  buildAnonymizedUserUpdate,
  buildAnonymizedUsername,
} from "../user-anonymization";

describe("user-anonymization", () => {
  it("用户名应带用户 ID 与随机后缀，且每次不同", () => {
    const first = buildAnonymizedUsername(BigInt(12));
    const second = buildAnonymizedUsername(BigInt(12));

    expect(first).toMatch(/^deleted_user_12_[0-9a-f]{12}$/);
    expect(second).toMatch(/^deleted_user_12_[0-9a-f]{12}$/);
    expect(first).not.toBe(second);
    // sys_user.username 初始迁移为 VARCHAR(50)
    expect(first.length).toBeLessThanOrEqual(50);
  });

  it("应清除全部 PII 并让会话失效", () => {
    const now = new Date("2026-02-03T04:05:06.000Z");
    const update = buildAnonymizedUserUpdate(BigInt(7), now);

    expect(update).toEqual(
      expect.objectContaining({
        nickname: ANONYMIZED_NICKNAME,
        email: null,
        phoneNumber: null,
        avatar: "",
        password: "",
        status: 0,
        loginIp: null,
        loginDate: null,
        refreshTokenHash: null,
        mustChangePassword: false,
        authVersion: { increment: 1 },
        remark: null,
        deptId: null,
        deletedAt: now,
      }),
    );
    expect(update.username).toMatch(/^deleted_user_7_[0-9a-f]{12}$/);
  });

  it("未传时间时应使用当前时间", () => {
    const before = Date.now();
    const update = buildAnonymizedUserUpdate(BigInt(1));
    const deletedAt = update.deletedAt as Date;

    expect(deletedAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(deletedAt.getTime()).toBeLessThanOrEqual(Date.now());
  });
});
