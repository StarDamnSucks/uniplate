/**
 * @file 分页参数单元测试
 */

import { BadRequestException } from "@nestjs/common";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getPaginationArgs, paginatedTimeQuery } from "../pagination";

describe("getPaginationArgs", () => {
  it("缺省时应使用默认分页", () => {
    expect(getPaginationArgs()).toEqual({
      skip: 0,
      take: 10,
      pageNum: 1,
      pageSize: 10,
    });
  });

  it("应限制单页最大条数", () => {
    const args = getPaginationArgs({ pageSize: "9999" });
    expect(args.pageSize).toBe(100);
    expect(args.take).toBe(100);
  });

  it("超大页码应被钳制，避免 skip 溢出", () => {
    const args = getPaginationArgs({ pageNum: "9999999999999999" });
    expect(args.pageNum).toBe(10_000);
    expect(args.skip).toBe(99_990);
    expect(Number.isSafeInteger(args.skip)).toBe(true);
  });

  it("非法值应回退默认值", () => {
    expect(getPaginationArgs({ pageNum: "abc", pageSize: "0" })).toMatchObject({
      pageNum: 1,
      pageSize: 10,
    });
    expect(getPaginationArgs({ pageNum: "-5" }).pageNum).toBe(1);
  });
});

describe("paginatedTimeQuery", () => {
  const findMany = vi.fn().mockResolvedValue([]);
  const count = vi.fn().mockResolvedValue(0);

  beforeEach(() => {
    findMany.mockClear();
    count.mockClear();
  });

  it("时间条件应与调用方已有条件合并，而不是覆盖", async () => {
    await paginatedTimeQuery(
      findMany,
      count,
      { loginTime: { not: null } },
      { startTime: "2026-01-01T00:00:00+08:00" },
      "loginTime",
      [{ loginTime: "desc" }],
    );

    const where = findMany.mock.calls[0][0].where;
    expect(where.loginTime.not).toBeNull();
    expect(where.loginTime.gte).toEqual(
      new Date("2026-01-01T00:00:00+08:00"),
    );
    expect(where.loginTime.lte).toBeUndefined();
  });

  it("同时传入起止时间时应写入 gte/lte", async () => {
    await paginatedTimeQuery(
      findMany,
      count,
      {},
      {
        startTime: "2026-01-01T00:00:00+08:00",
        endTime: "2026-01-02T00:00:00+08:00",
      },
      "operationTime",
      { operationTime: "desc" },
    );

    expect(findMany.mock.calls[0][0].where.operationTime).toEqual({
      gte: new Date("2026-01-01T00:00:00+08:00"),
      lte: new Date("2026-01-02T00:00:00+08:00"),
    });
  });

  it("未传时间参数时不应添加时间条件", async () => {
    await paginatedTimeQuery(
      findMany,
      count,
      { username: "alice" },
      {},
      "loginTime",
      { loginTime: "desc" },
    );

    expect(findMany.mock.calls[0][0].where).toEqual({ username: "alice" });
  });

  it("date-only 应被拒绝，避免按 UTC 零点解析丢 8 小时", async () => {
    await expect(
      paginatedTimeQuery(
        findMany,
        count,
        {},
        { endTime: "2026-11-11" },
        "loginTime",
        { loginTime: "desc" },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(findMany).not.toHaveBeenCalled();
  });

  it("无时区的 date-time 应被拒绝，避免按服务器本地时区解析", async () => {
    await expect(
      paginatedTimeQuery(
        findMany,
        count,
        {},
        { startTime: "2026-01-01T00:00:00" },
        "loginTime",
        { loginTime: "desc" },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(findMany).not.toHaveBeenCalled();
  });

  it("非法日期应被拒绝", async () => {
    await expect(
      paginatedTimeQuery(
        findMany,
        count,
        {},
        { startTime: "not-a-date" },
        "loginTime",
        { loginTime: "desc" },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("开始时间晚于结束时间应被拒绝", async () => {
    await expect(
      paginatedTimeQuery(
        findMany,
        count,
        {},
        {
          startTime: "2026-01-02T00:00:00+08:00",
          endTime: "2026-01-01T00:00:00+08:00",
        },
        "loginTime",
        { loginTime: "desc" },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
