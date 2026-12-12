/**
 * @file 数据权限过滤工具单元测试
 *
 * 测试 buildDataScopeFilter 函数在不同数据权限范围下的行为：
 * - scope 1: 全部数据权限
 * - scope 2: 自定义部门数据权限
 * - scope 3: 本部门数据权限
 * - scope 4: 本部门及以下数据权限（未完全实现）
 * - scope 5: 仅本人数据权限
 * - 未知 scope: 返回空过滤条件
 */

import { buildDataScopeFilter } from "../data-scope";
import { CurrentUser } from "@uniplate/server-core";

describe("buildDataScopeFilter", () => {
  /** 模拟当前登录用户 */
  const user: CurrentUser = {
    id: "42",
    username: "testuser",
    nickname: "Test",
    userType: "admin",
    isAdmin: false,
    deptId: "100",
    roleIds: ["1"],
    status: 1,
  };

  it("scope 1 (全部数据) 应返回空过滤条件", () => {
    const result = buildDataScopeFilter(user, 1);
    expect(result).toEqual({});
  });

  it("scope 2 (自定义部门) 有 deptIds 时应返回部门ID列表过滤条件", () => {
    const result = buildDataScopeFilter(user, 2, [
      BigInt(10),
      BigInt(20),
      BigInt(30),
    ]);
    expect(result).toEqual({
      deptId: { in: [BigInt(10), BigInt(20), BigInt(30)] },
    });
  });

  it("scope 2 (自定义部门) 空数组时应拒绝全部数据", () => {
    const result = buildDataScopeFilter(user, 2, []);
    expect(result).toEqual({ deptId: { in: [] } });
  });

  it("scope 2 (自定义部门) 未传 deptIds 时应拒绝全部数据", () => {
    const result = buildDataScopeFilter(user, 2);
    expect(result).toEqual({ deptId: { in: [] } });
  });

  it("scope 3 (本部门) 应返回当前用户所在部门的过滤条件", () => {
    const result = buildDataScopeFilter(user, 3);
    expect(result).toEqual({ deptId: { in: [BigInt(100)] } });
  });

  it("scope 4 无 allDepts 时应回退到本部门过滤", () => {
    const result = buildDataScopeFilter(user, 4);
    expect(result).toEqual({ deptId: { in: [BigInt(100)] } });
  });

  it("scope 4 有 allDepts 时应精确匹配子部门", () => {
    const allDepts = [
      { deptId: BigInt(100), ancestors: "" }, // 本部门
      { deptId: BigInt(200), ancestors: "100" }, // 直接子部门
      { deptId: BigInt(300), ancestors: "100,200" }, // 孙部门
      { deptId: BigInt(400), ancestors: "50,60" }, // 无关部门
      { deptId: BigInt(500), ancestors: "1000" }, // 无关部门
    ];
    const result = buildDataScopeFilter(user, 4, undefined, allDepts);
    expect(result).toEqual({
      deptId: { in: [BigInt(100), BigInt(200), BigInt(300)] },
    });
  });

  it("scope 4 应精确匹配 ancestors，避免前缀误匹配", () => {
    // deptId=10 不应匹配 ancestors='100,200'（前缀匹配陷阱）
    const userWithSmallDept: CurrentUser = { ...user, deptId: "10" };
    const allDepts = [
      { deptId: BigInt(10), ancestors: "" },
      { deptId: BigInt(100), ancestors: "1000" }, // ancestors 包含 '10' 子串但不匹配
      { deptId: BigInt(110), ancestors: "10,20" }, // 精确匹配
    ];
    const result = buildDataScopeFilter(
      userWithSmallDept,
      4,
      undefined,
      allDepts,
    );
    expect(result).toEqual({ deptId: { in: [BigInt(10), BigInt(110)] } });
  });

  it("scope 4 用户 deptId 为 null 时应拒绝全部数据", () => {
    const userNoDept: CurrentUser = { ...user, deptId: null };
    const result = buildDataScopeFilter(userNoDept, 4, undefined, []);
    expect(result).toEqual({ deptId: { in: [] } });
  });

  it("scope 4 应兼容历史 ancestors 中的前导零", () => {
    const userWithDept7: CurrentUser = { ...user, deptId: "7" };
    const allDepts = [
      { deptId: BigInt(7), ancestors: "0" },
      { deptId: BigInt(8), ancestors: "0,007" },
    ];

    const result = buildDataScopeFilter(userWithDept7, 4, undefined, allDepts);

    expect(result).toEqual({ deptId: { in: [BigInt(7), BigInt(8)] } });
  });

  it("scope 2 传入合法的 deptIds 数组应正确返回过滤条件", () => {
    const result = buildDataScopeFilter(user, 2, [BigInt(10), BigInt(20)]);
    expect(result).toEqual({ deptId: { in: [BigInt(10), BigInt(20)] } });
  });

  it("scope 3 用户 deptId 为 null 时应拒绝全部数据", () => {
    const userNoDept: CurrentUser = { ...user, deptId: null };
    const result = buildDataScopeFilter(userNoDept, 3);
    expect(result).toEqual({ deptId: { in: [] } });
  });

  it("scope 5 (仅本人) 应返回当前用户ID的过滤条件", () => {
    const result = buildDataScopeFilter(user, 5);
    expect(result).toEqual({ userId: BigInt(42) });
  });

  it("未知 scope 应拒绝全部数据", () => {
    const result = buildDataScopeFilter(user, 99);
    expect(result).toEqual({ deptId: { in: [] } });
  });
});
