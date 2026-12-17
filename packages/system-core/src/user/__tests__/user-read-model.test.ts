/**
 * @file 用户读模型单元测试
 *
 * 覆盖 SELECT 投影到响应 DTO 的纯映射：
 * - 部门字段扁平化
 * - 角色 ID 从角色简要信息派生
 */

import { toUserListItem } from "../user-read-model";

/** USER_SELECT 查询结果的最小样本（主键仍为 BigInt） */
const baseRow = {
  userId: 7n,
  username: "zhangsan",
  nickname: "张三",
  email: null,
  phoneNumber: null,
  avatar: null,
  status: 1,
  isAdmin: false,
  deptId: 10n,
  loginIp: null,
  loginDate: null,
  createTime: new Date("2026-01-01T00:00:00.000Z"),
  updateTime: new Date("2026-01-02T00:00:00.000Z"),
};

describe("toUserListItem", () => {
  it("应扁平化部门并附加角色信息", () => {
    const roles = [{ roleId: "2", roleName: "运营" }];

    const item = toUserListItem(
      { ...baseRow, dept: { deptName: "研发部" } } as any,
      roles,
    );

    expect(item).toEqual({
      ...baseRow,
      deptName: "研发部",
      roleIds: ["2"],
      roles,
    });
    expect(item).not.toHaveProperty("dept");
  });

  it("用户没有部门时 deptName 应为 null", () => {
    const item = toUserListItem({ ...baseRow, dept: null } as any, []);

    expect(item.deptName).toBeNull();
    expect(item.deptId).toBe(10n);
  });

  it("没有角色时 roleIds 应为空数组", () => {
    const item = toUserListItem({ ...baseRow, dept: null } as any, []);

    expect(item.roleIds).toEqual([]);
    expect(item.roles).toEqual([]);
  });
});
