/**
 * @file 用户筛选条件测试
 */
import { buildUserFilters } from "../user-filter";

describe("buildUserFilters", () => {
  it("keyword 中的 LIKE 通配符应被转义", () => {
    const where = buildUserFilters({ keyword: "100%_admin" });

    // username 是 citext，模糊搜索必须查生成列 username_search 才能命中 trgm 索引
    expect(where.OR?.[0]).toEqual({
      usernameSearch: { contains: "100\\%\\_admin", mode: "insensitive" },
    });
    expect(where.OR?.[1]).toEqual({
      nickname: { contains: "100\\%\\_admin", mode: "insensitive" },
    });
  });

  it("username 筛选应查生成列而不是 citext 列", () => {
    const where = buildUserFilters({ username: "admin" });

    expect(where).toHaveProperty("usernameSearch");
    expect(where).not.toHaveProperty("username");
  });
});
