/**
 * @file 用户更新策略纯函数单元测试
 *
 * 这些判定原先内联在 SysUserService.update / assertUpdateAllowed 中，
 * 抽成纯函数后用单测锁定行为：部门变更推导、敏感字段判定、
 * 自我修改限制、UpdateInput 构建与缓存失效字段。
 */

import type { CurrentUser } from "@uniplate/server-core";
import {
  buildUserUpdatePlan,
  getSelfUpdateForbiddenMessage,
  needsTargetRoleCheck,
  resolveDeptChange,
  resolveUserCacheFields,
} from "../user-update-policy";

/** 超管操作者 */
const adminUser: CurrentUser = {
  id: "1",
  username: "admin",
  nickname: "Admin",
  userType: "admin",
  isAdmin: true,
  roleIds: ["1"],
  deptId: "1",
  status: 1,
};

/** 非超管操作者 */
const scopedUser: CurrentUser = {
  ...adminUser,
  id: "42",
  username: "manager",
  isAdmin: false,
  roleIds: ["2"],
  deptId: "10",
};

describe("resolveDeptChange", () => {
  it("未传 deptId 时应保持原部门且不算变更", () => {
    expect(resolveDeptChange(10n, undefined)).toEqual({
      currentDeptId: "10",
      nextDeptId: "10",
      deptChanged: false,
    });
  });

  it("传入相同部门时应不算变更", () => {
    expect(resolveDeptChange(10n, "10").deptChanged).toBe(false);
  });

  it("传入不同部门时应算变更", () => {
    expect(resolveDeptChange(10n, "20")).toEqual({
      currentDeptId: "10",
      nextDeptId: "20",
      deptChanged: true,
    });
  });

  it("显式置空部门时应算变更", () => {
    expect(resolveDeptChange(10n, null)).toEqual({
      currentDeptId: "10",
      nextDeptId: null,
      deptChanged: true,
    });
  });

  it("原部门为空时按 null 参与比较", () => {
    expect(resolveDeptChange(null, "5")).toEqual({
      currentDeptId: null,
      nextDeptId: "5",
      deptChanged: true,
    });
    expect(resolveDeptChange(null, undefined).deptChanged).toBe(false);
  });
});

describe("needsTargetRoleCheck", () => {
  it("修改状态、角色或用户名时应校验目标角色层级", () => {
    expect(needsTargetRoleCheck({ status: 1 }, "old")).toBe(true);
    expect(needsTargetRoleCheck({ roleIds: [] }, "old")).toBe(true);
    expect(needsTargetRoleCheck({ username: "new" }, "old")).toBe(true);
  });

  it("用户名不变或只改普通资料时无需校验", () => {
    expect(needsTargetRoleCheck({ username: "old" }, "old")).toBe(false);
    expect(needsTargetRoleCheck({ nickname: "x", email: null }, "old")).toBe(
      false,
    );
  });
});

describe("getSelfUpdateForbiddenMessage", () => {
  it("非超管修改自己的状态或角色应被拒绝", () => {
    expect(getSelfUpdateForbiddenMessage(42n, scopedUser, { status: 0 })).toBe(
      "不能修改自己的状态或角色",
    );
    expect(
      getSelfUpdateForbiddenMessage(42n, scopedUser, { roleIds: ["2"] }),
    ).toBe("不能修改自己的状态或角色");
  });

  it("非超管修改自己的部门应被拒绝", () => {
    expect(getSelfUpdateForbiddenMessage(42n, scopedUser, { deptId: "10" })).toBe(
      "不能修改自己的部门",
    );
  });

  it("超管或修改他人时不受自我修改限制", () => {
    expect(getSelfUpdateForbiddenMessage(1n, adminUser, { status: 0 })).toBeNull();
    expect(getSelfUpdateForbiddenMessage(43n, scopedUser, { status: 0 })).toBeNull();
    expect(getSelfUpdateForbiddenMessage(42n, scopedUser, { nickname: "n" })).toBeNull();
  });
});

describe("buildUserUpdatePlan", () => {
  it("只透明白名单字段并附加部门连接", () => {
    const plan = buildUserUpdatePlan(
      {
        username: "new",
        nickname: "n",
        email: null,
        status: 1,
        roleIds: ["2"],
        deptId: "5",
      },
      10n,
    );

    expect(plan).toEqual({
      currentDeptId: "10",
      nextDeptId: "5",
      deptChanged: true,
      updateData: {
        username: "new",
        nickname: "n",
        email: null,
        status: 1,
        dept: { connect: { deptId: 5n } },
        authVersion: { increment: 1 },
      },
    });
  });

  it("部门置空时应生成 disconnect", () => {
    const plan = buildUserUpdatePlan({ deptId: null }, 10n);

    expect(plan.updateData.dept).toEqual({ disconnect: true });
    expect(plan.deptChanged).toBe(true);
  });

  it("停用用户时应撤销 Refresh Token 并递增 authVersion", () => {
    const plan = buildUserUpdatePlan({ status: 0 }, 10n);

    expect(plan.updateData).toEqual({
      status: 0,
      refreshTokenHash: null,
      authVersion: { increment: 1 },
    });
    expect(plan.deptChanged).toBe(false);
  });

  it("停用且改部门时 authVersion 只递增一次", () => {
    const plan = buildUserUpdatePlan({ status: 0, deptId: "5" }, 10n);

    expect(plan.updateData.authVersion).toEqual({ increment: 1 });
  });

  it("没有可更新字段时 UpdateInput 为空对象", () => {
    expect(buildUserUpdatePlan({}, 10n).updateData).toEqual({});
  });
});

describe("resolveUserCacheFields", () => {
  it("角色或部门变化应清权限缓存，状态或部门变化应清状态缓存", () => {
    expect(
      resolveUserCacheFields({
        rolesChanged: true,
        deptTouched: false,
        statusTouched: false,
        deptChanged: false,
      }),
    ).toEqual(["permissions"]);

    expect(
      resolveUserCacheFields({
        rolesChanged: false,
        deptTouched: true,
        statusTouched: true,
        deptChanged: true,
      }),
    ).toEqual(["permissions", "status"]);
  });

  it("无相关变更时不应清缓存", () => {
    expect(
      resolveUserCacheFields({
        rolesChanged: false,
        deptTouched: false,
        statusTouched: false,
        deptChanged: false,
      }),
    ).toEqual([]);
  });
});
