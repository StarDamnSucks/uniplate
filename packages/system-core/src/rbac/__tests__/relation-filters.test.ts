/**
 * @file 嵌套关系软删除过滤常量的契约测试
 *
 * 软删除扩展不作用于 include/select 的嵌套关系，漏写 deletedAt 会把
 * 已软删角色/部门当成有效数据。这里锁定常量取值，防止有人为了
 * 「少写一点」把它改成空对象。
 */
import { describe, expect, it } from "vitest";

import {
  ACTIVE_ROLE_FILTER,
  NOT_DELETED_DEPT_FILTER,
  NOT_DELETED_MENU_FILTER,
  NOT_DELETED_ROLE_FILTER,
} from "../relation-filters";

describe("关系过滤常量", () => {
  it("鉴权用角色过滤必须同时排除停用与软删", () => {
    expect(ACTIVE_ROLE_FILTER).toEqual({ status: 1, deletedAt: null });
  });

  it("回显用角色过滤只排除软删（允许停用）", () => {
    expect(NOT_DELETED_ROLE_FILTER).toEqual({ deletedAt: null });
  });

  it("部门与菜单过滤必须带 deletedAt", () => {
    expect(NOT_DELETED_DEPT_FILTER).toEqual({ deletedAt: null });
    expect(NOT_DELETED_MENU_FILTER).toEqual({ deletedAt: null });
  });
});
