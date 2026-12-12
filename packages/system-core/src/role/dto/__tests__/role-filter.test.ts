/**
 * @file 角色筛选条件测试
 */
import { buildRoleFilters } from "../role-filter";

describe("buildRoleFilters", () => {
  it("roleKey 筛选应查生成列而不是 citext 列", () => {
    const where = buildRoleFilters({ roleKey: "sys" });

    // role_key 是 citext，模糊搜索必须查生成列 role_key_search 才能命中 trgm 索引
    expect(where).toEqual({
      roleKeySearch: { contains: "sys", mode: "insensitive" },
    });
  });

  it("roleName 筛选保留在 varchar 列上", () => {
    const where = buildRoleFilters({ roleName: "管理" });

    expect(where).toEqual({
      roleName: { contains: "管理", mode: "insensitive" },
    });
  });
});
