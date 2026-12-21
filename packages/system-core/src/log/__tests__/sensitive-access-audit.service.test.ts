/**
 * @file 敏感信息查看审计服务测试
 *
 * 覆盖：
 * - 审计 payload 只含场景/目标/字段，不含明文
 * - 查询串中的字段值被统一打码
 * - 有部门时补齐部门名，无部门时不查缓存
 * - 写库失败向上抛出（调用方据此不返回明文）
 */

import { describe, expect, it, vi } from "vitest";
import type { CurrentUser } from "@uniplate/server-core";
import { SensitiveAccessAuditService } from "../sensitive-access-audit.service";
import { PrismaOperationLogWriter } from "../operation-log-writer.service";
import type { OperationLogWriter } from "@uniplate/server-core";

/** 审计服务只依赖 writer 的三个方法，单测无需构造真实 Prisma 依赖 */
function createService(writer: OperationLogWriter): SensitiveAccessAuditService {
  return new SensitiveAccessAuditService(
    writer as unknown as PrismaOperationLogWriter,
  );
}

const USER: CurrentUser = {
  id: "1",
  username: "admin",
  nickname: "管理员",
  userType: "admin",
  isAdmin: true,
  deptId: "10",
  roleIds: ["1"],
  status: 1,
};

function createWriter() {
  return {
    write: vi.fn().mockResolvedValue(undefined),
    writeDeadLetter: vi.fn(),
    getDeptName: vi.fn().mockResolvedValue("研发部"),
  } satisfies OperationLogWriter;
}

describe("SensitiveAccessAuditService", () => {
  it("写入只含元数据的审计日志", async () => {
    const writer = createWriter();
    const service = createService(writer);

    await service.record(
      { scene: "user-list", targetId: "7", fields: ["email"] },
      USER,
      {
        method: "GET",
        url: "/sys-users/7/sensitive?field=email",
        ip: "10.0.0.1",
      },
    );

    expect(writer.write).toHaveBeenCalledTimes(1);
    const payload = writer.write.mock.calls[0]?.[0];
    expect(payload).toMatchObject({
      businessType: 9,
      requestModule: "敏感信息查看",
      requestMethod: 0,
      username: "admin",
      userId: BigInt(1),
      operatorIp: "10.0.0.1",
      deptName: "研发部",
      status: 1,
    });
    // 查询串中的字段值统一打码，但保留参数名
    expect(payload.requestUrl).toBe("/sys-users/7/sensitive?field=***");
    // 请求参数只记录元数据，响应结果不含明文
    expect(JSON.parse(payload.operationParam)).toEqual({
      scene: "user-list",
      targetId: "7",
      fields: ["email"],
    });
    expect(payload.operationParam).not.toContain("alice@example.com");
    expect(payload.operationResult).toBe('{"success":true}');
  });

  it("无部门时跳部门名查询", async () => {
    const writer = createWriter();
    const service = createService(writer);

    await service.record(
      { scene: "login-log", targetId: "1", fields: ["ipAddress"] },
      { ...USER, deptId: null },
      { method: "GET", url: "/sys-logs/logins/1/sensitive" },
    );

    expect(writer.getDeptName).not.toHaveBeenCalled();
    expect(writer.write.mock.calls[0]?.[0].deptName).toBe("");
  });

  it("写库失败应向上抛出", async () => {
    const writer = createWriter();
    writer.write.mockRejectedValueOnce(new Error("db down"));
    const service = createService(writer);

    await expect(
      service.record(
        { scene: "dept-list", targetId: "1", fields: ["phone"] },
        USER,
        { method: "GET", url: "/sys-depts/1/sensitive" },
      ),
    ).rejects.toThrow("db down");
  });
});
