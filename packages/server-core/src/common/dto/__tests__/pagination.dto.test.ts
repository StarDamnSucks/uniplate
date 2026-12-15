/**
 * @file 分页 DTO 与分页解析的一致性测试
 *
 * 回归（第五轮 P3-16）：`PaginationDto` 曾允许 `pageNum` 到 1_000_000，
 * 而 `getPaginationArgs` 的上限是 10_000 且静默 clamp。请求 `pageNum=20000`
 * 会拿到第 10000 页的数据，前端「第 X / Y 页」与用户操作不符且没有任何提示。
 * 这里把「校验上限」与「解析上限」锁成同一个常量。
 */

import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { describe, expect, it } from "vitest";

import { PaginationDto } from "../pagination.dto";
import { MAX_PAGE_NUM, getPaginationArgs } from "../../utils/pagination";

/** 校验一个查询对象，返回错误消息列表 */
async function validateQuery(query: Record<string, unknown>): Promise<string[]> {
  const dto = plainToInstance(PaginationDto, query);
  const errors = await validate(dto);
  return errors.flatMap((error) =>
    Object.values(error.constraints ?? {}),
  );
}

describe("PaginationDto", () => {
  it("页码上限应与 getPaginationArgs 的钳制上限一致", async () => {
    // 上限本身必须是合法值
    expect(await validateQuery({ pageNum: MAX_PAGE_NUM })).toHaveLength(0);
    // 超过上限必须明确拒绝，而不是被静默钳制到 MAX_PAGE_NUM
    expect(
      await validateQuery({ pageNum: MAX_PAGE_NUM + 1 }),
    ).toContain("页码超出允许范围");
  });

  it("远超上限的页码应返回校验错误", async () => {
    expect(await validateQuery({ pageNum: 1_000_000 })).toContain(
      "页码超出允许范围",
    );
  });

  it("合法页码应通过校验", async () => {
    expect(await validateQuery({ pageNum: 1, pageSize: 10 })).toHaveLength(0);
  });

  it("排序参数：合法值应通过校验", async () => {
    expect(
      await validateQuery({ sortField: "createTime", sortOrder: "asc" }),
    ).toHaveLength(0);
    expect(
      await validateQuery({ sortField: "createTime", sortOrder: "desc" }),
    ).toHaveLength(0);
    // 只传字段时方向缺省，由 buildOrderBy 兜底为 asc
    expect(await validateQuery({ sortField: "createTime" })).toHaveLength(0);
  });

  it("排序方向非法时应返回校验错误", async () => {
    for (const sortOrder of ["ASC", "sideways", "1"]) {
      expect(await validateQuery({ sortField: "createTime", sortOrder })).toContain(
        "排序方向必须为 asc 或 desc",
      );
    }
  });

  it("排序字段超长时应返回校验错误", async () => {
    expect(await validateQuery({ sortField: "a".repeat(65) })).not.toHaveLength(
      0,
    );
  });

  it("解析时仍应钳制到同一上限，作为 DTO 之外的兜底", () => {
    // 非 HTTP 入口（内部调用、脚本）可能绕过 DTO，解析层必须继续兜底
    const args = getPaginationArgs({ pageNum: MAX_PAGE_NUM + 1 });
    expect(args.pageNum).toBe(MAX_PAGE_NUM);
    expect(args.skip).toBe((MAX_PAGE_NUM - 1) * args.pageSize);
  });
});
