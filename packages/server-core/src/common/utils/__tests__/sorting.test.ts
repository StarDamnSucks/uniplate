/**
 * @file 白名单排序工具单测
 *
 * 锁定三条契约：
 * - 未传 sortField 时保持各接口原有默认排序；
 * - 白名单字段映射为 Prisma orderBy，并追加稳定排序键；
 * - 白名单外字段（含原型链键）必须 400，而不是静默忽略。
 */

import { BadRequestException } from "@nestjs/common";
import { ERROR_CODES } from "@uniplate/contracts";
import { describe, expect, it } from "vitest";

import { buildOrderBy } from "../sorting";

/** 测试用白名单 */
const WHITELIST = {
  username: "username",
  createTime: "createTime",
} as const;

/** 提取 BadRequestException 的响应体 */
function getResponseBody(error: unknown): { code?: number; message?: string } {
  if (!(error instanceof BadRequestException)) return {};
  return error.getResponse() as { code?: number; message?: string };
}

describe("buildOrderBy", () => {
  it("未传 sortField 时应返回默认排序", () => {
    expect(
      buildOrderBy(undefined, WHITELIST, [{ createTime: "desc" }]),
    ).toEqual([{ createTime: "desc" }]);
    expect(buildOrderBy({}, WHITELIST, [{ createTime: "desc" }])).toEqual([
      { createTime: "desc" },
    ]);
  });

  it("白名单字段应按指定方向映射为 orderBy", () => {
    expect(
      buildOrderBy(
        { sortField: "username", sortOrder: "asc" },
        WHITELIST,
        [{ createTime: "desc" }],
      ),
    ).toEqual([{ username: "asc" }]);
    expect(
      buildOrderBy(
        { sortField: "username", sortOrder: "desc" },
        WHITELIST,
        [{ createTime: "desc" }],
      ),
    ).toEqual([{ username: "desc" }]);
  });

  it("缺省方向应为 asc（DTO 之外的兜底）", () => {
    expect(
      buildOrderBy({ sortField: "createTime" }, WHITELIST, []),
    ).toEqual([{ createTime: "asc" }]);
    expect(
      buildOrderBy(
        { sortField: "createTime", sortOrder: "sideways" },
        WHITELIST,
        [],
      ),
    ).toEqual([{ createTime: "asc" }]);
  });

  it("应追加稳定排序键，且不与主排序字段重复", () => {
    expect(
      buildOrderBy(
        { sortField: "username", sortOrder: "desc" },
        WHITELIST,
        [],
        "userId",
      ),
    ).toEqual([{ username: "desc" }, { userId: "desc" }]);
    // 主排序字段本身就是稳定键时不再追加
    expect(
      buildOrderBy(
        { sortField: "createTime", sortOrder: "asc" },
        WHITELIST,
        [],
        "createTime",
      ),
    ).toEqual([{ createTime: "asc" }]);
  });

  it("白名单外字段应抛出 400", () => {
    expect(() =>
      buildOrderBy({ sortField: "password" }, WHITELIST, []),
    ).toThrow(BadRequestException);

    try {
      buildOrderBy({ sortField: "password" }, WHITELIST, []);
    } catch (error) {
      const body = getResponseBody(error);
      expect(body.code).toBe(ERROR_CODES.BAD_REQUEST);
      expect(body.message).toContain("password");
    }
  });

  it("原型链上的键也必须视为白名单外", () => {
    for (const field of ["constructor", "__proto__", "toString"]) {
      expect(() => buildOrderBy({ sortField: field }, WHITELIST, [])).toThrow(
        BadRequestException,
      );
    }
  });
});
