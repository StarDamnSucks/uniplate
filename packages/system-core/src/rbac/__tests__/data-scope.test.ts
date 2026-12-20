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

import { buildDataScopeFilter, mergeRoleScopes } from "../data-scope";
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

  it("scope 3 即使传入 allDepts 也只返回本部门，不展开子树", () => {
    const result = buildDataScopeFilter(user, 3, undefined, [
      { deptId: BigInt(100), ancestors: "" },
      { deptId: BigInt(200), ancestors: "100" },
    ]);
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
      { deptId: BigInt(600), ancestors: "" }, // 无关且没有祖先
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

  it("scope 4 有 allDepts 但为空时应拒绝全部数据", () => {
    expect(buildDataScopeFilter(user, 4, undefined, [])).toEqual({
      deptId: { in: [] },
    });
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

  it.each([0, -1, 2.5, Number.NaN, undefined as unknown as number])(
    "非法 scope %s 应拒绝全部数据",
    (scope) => {
      expect(buildDataScopeFilter(user, scope)).toEqual({
        deptId: { in: [] },
      });
    },
  );
});

describe("mergeRoleScopes", () => {
  const allDepts = [
    { deptId: BigInt(10), ancestors: "0" }, // 本部门
    { deptId: BigInt(11), ancestors: "0,10" }, // 子部门
    { deptId: BigInt(12), ancestors: "0,010" }, // 兼容前导零的子部门
    { deptId: BigInt(13), ancestors: "0,100" }, // 前缀相似但无关
    { deptId: BigInt(14), ancestors: "" }, // 无关且没有祖先
  ];

  it("无角色时应返回 null", () => {
    expect(mergeRoleScopes([], BigInt(10))).toBeNull();
  });

  it("任一角色为全部数据时返回 scope=1", () => {
    expect(
      mergeRoleScopes(
        [{ dataScope: 3 }, { dataScope: 1 }, { dataScope: 5 }],
        BigInt(10),
      ),
    ).toEqual({ dataScope: 1, deptIds: [] });
  });

  it("只有仅本人角色时保持 scope=5", () => {
    expect(
      mergeRoleScopes([{ dataScope: 5 }, { dataScope: 5 }], BigInt(10)),
    ).toEqual({ dataScope: 5, deptIds: [] });
  });

  it("只有仅本人角色时忽略残留的自定义部门关联", () => {
    expect(
      mergeRoleScopes([{ dataScope: 5 }], BigInt(10), [BigInt(20)]),
    ).toEqual({ dataScope: 5, deptIds: [] });
  });

  it.each([3, 4])("单一部门范围 scope=%s 保持原值，不展开部门", (scope) => {
    expect(mergeRoleScopes([{ dataScope: scope }], BigInt(10))).toEqual({
      dataScope: scope,
      deptIds: [],
    });
  });

  it("部门范围与仅本人混合时忽略仅本人并保持单一部门范围", () => {
    expect(
      mergeRoleScopes([{ dataScope: 3 }, { dataScope: 5 }], BigInt(10)),
    ).toEqual({ dataScope: 3, deptIds: [] });
    expect(
      mergeRoleScopes([{ dataScope: 5 }, { dataScope: 4 }], BigInt(10)),
    ).toEqual({ dataScope: 4, deptIds: [] });
  });

  it("自定义部门与本部门混合时同时保留自定义部门与本部门", () => {
    expect(
      mergeRoleScopes(
        [{ dataScope: 2 }, { dataScope: 3 }],
        BigInt(10),
        [BigInt(20)],
      ),
    ).toEqual({
      dataScope: 2,
      deptIds: [BigInt(20), BigInt(10)],
    });
  });

  it("scope=3 与 scope=2 混合时即使有部门树也只为 scope=3 补本部门", () => {
    expect(
      mergeRoleScopes(
        [{ dataScope: 2 }, { dataScope: 3 }],
        BigInt(10),
        [BigInt(20)],
        allDepts,
      ),
    ).toEqual({
      dataScope: 2,
      deptIds: [BigInt(20), BigInt(10)],
    });
  });

  it("本部门与本部门及以下混合时展开子树并保持单调去重", () => {
    expect(
      mergeRoleScopes(
        [{ dataScope: 3 }, { dataScope: 4 }],
        BigInt(10),
        [BigInt(20), BigInt(10)],
        allDepts,
      ),
    ).toEqual({
      dataScope: 2,
      deptIds: [BigInt(20), BigInt(10), BigInt(11), BigInt(12)],
    });
  });

  it("自定义部门与 scope=4 混合且缺少 allDepts 时退化为仅本部门", () => {
    expect(
      mergeRoleScopes(
        [{ dataScope: 2 }, { dataScope: 4 }],
        BigInt(10),
        [BigInt(20)],
      ),
    ).toEqual({
      dataScope: 2,
      deptIds: [BigInt(20), BigInt(10)],
    });
  });

  it("省略 customDeptIds 时按空数组合并本部门及以下", () => {
    expect(
      mergeRoleScopes(
        [{ dataScope: 3 }, { dataScope: 4 }],
        BigInt(10),
        undefined,
        allDepts,
      ),
    ).toEqual({
      dataScope: 2,
      deptIds: [BigInt(10), BigInt(11), BigInt(12)],
    });
  });

  it("用户没有本部门时只保留自定义部门", () => {
    expect(
      mergeRoleScopes(
        [{ dataScope: 2 }, { dataScope: 3 }],
        null,
        [BigInt(20)],
      ),
    ).toEqual({ dataScope: 2, deptIds: [BigInt(20)] });
    expect(
      mergeRoleScopes(
        [{ dataScope: 2 }, { dataScope: 4 }],
        null,
        [BigInt(20)],
        allDepts,
      ),
    ).toEqual({ dataScope: 2, deptIds: [BigInt(20)] });
  });

  it("并集非空且包含仅本人角色时不回退为 scope=5", () => {
    expect(
      mergeRoleScopes(
        [{ dataScope: 5 }, { dataScope: 2 }, { dataScope: 3 }],
        BigInt(10),
        [BigInt(20)],
      ),
    ).toEqual({
      dataScope: 2,
      deptIds: [BigInt(20), BigInt(10)],
    });
  });

  it("并集为空但包含仅本人角色时回退为 scope=5", () => {
    expect(
      mergeRoleScopes(
        [{ dataScope: 5 }, { dataScope: 2 }],
        BigInt(10),
        [],
      ),
    ).toEqual({ dataScope: 5, deptIds: [] });
  });

  it("并集为空且不包含仅本人角色时保持 scope=2 空集合", () => {
    expect(
      mergeRoleScopes(
        [{ dataScope: 2 }, { dataScope: 2 }],
        BigInt(10),
        [],
      ),
    ).toEqual({ dataScope: 2, deptIds: [] });
  });

  it.each([
    ["0", 0],
    ["6", 6],
    ["负数", -1],
    ["小数", 2.5],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["字符串", "3" as unknown as number],
    ["null", null as unknown as number],
    ["undefined", undefined as unknown as number],
  ])("非法 dataScope（%s）按仅本人处理", (_label, value) => {
    expect(mergeRoleScopes([{ dataScope: value }], BigInt(10))).toEqual({
      dataScope: 5,
      deptIds: [],
    });
  });
});
