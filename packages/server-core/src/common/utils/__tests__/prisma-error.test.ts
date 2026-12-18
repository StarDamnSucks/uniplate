/**
 * @file Prisma 错误映射单元测试
 */

import { describe, expect, it } from "vitest";
import {
  BadRequestException,
  ConflictException,
  InternalServerErrorException,
  NotFoundException,
} from "@nestjs/common";
import {
  getUniqueConflictTargets,
  handlePrismaError,
} from "../prisma-error";

function prismaError(code: string): Error {
  return Object.assign(new Error(code), { code });
}

describe("handlePrismaError", () => {
  it("P2000 字段超长应返回 400", () => {
    expect(() => handlePrismaError(prismaError("P2000"))).toThrow(
      BadRequestException,
    );
  });

  it("P2002 唯一冲突应返回 409 并支持自定义消息", () => {
    expect(() =>
      handlePrismaError(prismaError("P2002"), {
        uniqueMessage: "用户名已存在",
      }),
    ).toThrow("用户名已存在");
    expect(() => handlePrismaError(prismaError("P2002"))).toThrow(
      ConflictException,
    );
  });

  it("P2002 应支持按冲突目标细分文案", () => {
    const roleConflict = Object.assign(new Error("Unique constraint"), {
      code: "P2002",
      meta: { target: ["userId", "roleId"] },
    });

    expect(() =>
      handlePrismaError(roleConflict, {
        uniqueMessage: "用户名已存在",
        uniqueMessageFor: (targets) =>
          targets.some((t) => t.includes("role"))
            ? "角色分配冲突，请重试"
            : undefined,
      }),
    ).toThrow("角色分配冲突，请重试");

    // 回调返回 undefined 时回退默认文案
    expect(() =>
      handlePrismaError(prismaError("P2002"), {
        uniqueMessage: "用户名已存在",
        uniqueMessageFor: () => undefined,
      }),
    ).toThrow("用户名已存在");
  });

  it("getUniqueConflictTargets 应兼容数组、字符串与缺失 meta", () => {
    expect(
      getUniqueConflictTargets(
        Object.assign(new Error("x"), {
          code: "P2002",
          meta: { target: ["username"] },
        }),
      ),
    ).toEqual(["username"]);
    expect(
      getUniqueConflictTargets(
        Object.assign(new Error("x"), {
          code: "P2002",
          meta: { target: "sys_user_role_pkey" },
        }),
      ),
    ).toEqual(["sys_user_role_pkey"]);
    expect(getUniqueConflictTargets(prismaError("P2002"))).toEqual([]);
    expect(getUniqueConflictTargets(new Error("x"))).toEqual([]);
  });

  it("P2003 外键失败应返回 400 并支持自定义消息", () => {
    expect(() =>
      handlePrismaError(prismaError("P2003"), {
        foreignKeyMessage: "部门不存在",
      }),
    ).toThrow("部门不存在");
    expect(() => handlePrismaError(prismaError("P2003"))).toThrow(
      BadRequestException,
    );
  });

  it("P2034 写冲突/死锁与 P2028 事务错误应返回 409", () => {
    expect(() => handlePrismaError(prismaError("P2034"))).toThrow(
      "并发冲突，请重试",
    );
    expect(() => handlePrismaError(prismaError("P2034"))).toThrow(
      ConflictException,
    );
    expect(() => handlePrismaError(prismaError("P2028"))).toThrow(
      "并发冲突，请重试",
    );
    expect(() => handlePrismaError(prismaError("P2028"))).toThrow(
      ConflictException,
    );
  });

  it("P2004 约束失败应返回 400", () => {
    expect(() => handlePrismaError(prismaError("P2004"))).toThrow(
      "数据完整性约束校验失败",
    );
  });

  it("P2011 非空约束失败应返回 400", () => {
    expect(() => handlePrismaError(prismaError("P2011"))).toThrow(
      BadRequestException,
    );
    expect(() => handlePrismaError(prismaError("P2011"))).toThrow(
      "必填字段不能为空",
    );
  });

  it("P2014 关系约束失败应返回 409", () => {
    expect(() => handlePrismaError(prismaError("P2014"))).toThrow(
      ConflictException,
    );
    expect(() => handlePrismaError(prismaError("P2014"))).toThrow(
      "关联数据仍被引用，无法完成操作",
    );
  });

  it("P2022 列不存在属于服务端结构问题，应返回 500 且不泄露细节", () => {
    expect(() => handlePrismaError(prismaError("P2022"))).toThrow(
      InternalServerErrorException,
    );
    expect(() => handlePrismaError(prismaError("P2022"))).toThrow(
      "服务器内部错误",
    );
  });

  it("P2023 无效 ID/数据不一致应返回 400", () => {
    expect(() => handlePrismaError(prismaError("P2023"))).toThrow(
      BadRequestException,
    );
    expect(() => handlePrismaError(prismaError("P2023"))).toThrow(
      "参数格式无效",
    );
  });

  it("真实 PrismaClientUnknownRequestError（SQLSTATE 23514）应返回 400", () => {
    const error = Object.assign(
      new Error(
        'ConnectorError(ConnectorError { user_facing_error: None, kind: QueryError(PostgresError { code: "23514", message: "new row violates check constraint", severity: "ERROR", transient: false }) })',
      ),
      { name: "PrismaClientUnknownRequestError" },
    );

    expect(error).not.toHaveProperty("code");
    expect(() => handlePrismaError(error)).toThrow(
      "数据完整性约束校验失败",
    );
    expect(() => handlePrismaError(error)).toThrow(BadRequestException);
  });

  it("PrismaClientValidationError 消息含 23514 时不应误判为约束错误", () => {
    const validationError = Object.assign(
      new Error('Invalid value "23514_probe" for field deptName'),
      { name: "PrismaClientValidationError" },
    );

    expect(() => handlePrismaError(validationError)).toThrow(
      validationError.message,
    );
  });

  it("P2025 记录不存在应返回 404", () => {
    expect(() => handlePrismaError(prismaError("P2025"))).toThrow(
      NotFoundException,
    );
  });

  it("未知错误应原样抛出", () => {
    const error = new Error("unknown");
    expect(() => handlePrismaError(error)).toThrow(error);
  });
});
