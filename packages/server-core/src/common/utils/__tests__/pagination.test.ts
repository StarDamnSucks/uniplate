/**
 * @file 分页参数单元测试
 */

import { BadRequestException } from "@nestjs/common";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getPaginationArgs,
  MAX_PAGE_NUM,
  MAX_PAGE_SIZE,
  paginatedTimeQuery,
} from "../pagination";

describe("getPaginationArgs", () => {
  it("缺省时应使用默认分页", () => {
    expect(getPaginationArgs()).toEqual({
      skip: 0,
      take: 10,
      pageNum: 1,
      pageSize: 10,
    });
  });

  it("超过单页上限应拒绝，而不是静默钳制", () => {
    expect(() => getPaginationArgs({ pageSize: "9999" })).toThrow(
      BadRequestException,
    );
  });

  it("超大页码应拒绝，避免 skip 溢出", () => {
    expect(() => getPaginationArgs({ pageNum: "9999999999999999" })).toThrow(
      BadRequestException,
    );
  });

  it("上限本身仍应可解析", () => {
    const args = getPaginationArgs({
      pageNum: MAX_PAGE_NUM,
      pageSize: MAX_PAGE_SIZE,
    });
    expect(args.pageNum).toBe(MAX_PAGE_NUM);
    expect(args.pageSize).toBe(MAX_PAGE_SIZE);
    expect(Number.isSafeInteger(args.skip)).toBe(true);
  });

  it("非法值应与 DTO 一致地拒绝", () => {
    for (const query of [
      { pageNum: "abc" },
      { pageSize: "0" },
      { pageNum: "-5" },
      { pageNum: 1.5 },
    ]) {
      expect(() => getPaginationArgs(query)).toThrow(BadRequestException);
    }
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

    const where = findMany.mock.calls[0]![0].where;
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

    expect(findMany.mock.calls[0]![0].where.operationTime).toEqual({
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

    expect(findMany.mock.calls[0]![0].where).toEqual({ username: "alice" });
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
