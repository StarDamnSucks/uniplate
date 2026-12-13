import { describe, expect, it } from "vitest";

import { buildUserFilters } from "../dto/user-filter";

describe("buildUserFilters", () => {
  it("deptId=0 应查询未分配部门（dept_id IS NULL）的用户", () => {
    expect(buildUserFilters({ deptId: "0" })).toEqual({ deptId: null });
  });

  it("deptId 非 0 时按 BigInt 精确匹配", () => {
    expect(buildUserFilters({ deptId: "12" })).toEqual({
      deptId: BigInt(12),
    });
  });
});
