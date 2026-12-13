import { describe, expect, it } from "vitest";

import type { SysUser } from "@/services/user";

import {
  buildCreateUserPayload,
  buildUpdateUserPayload,
  type UserFormValues,
} from "../_components/user-form-payload";

const values: UserFormValues = {
  username: "  user1  ",
  nickname: " 用户一 ",
  password: "",
  email: "  ",
  phoneNumber: " ",
  status: "0",
  deptId: "",
  roleIds: [],
};

function originalUser(partial: Partial<SysUser> = {}): SysUser {
  return {
    id: "1",
    username: "user1",
    nickname: "用户一",
    email: undefined,
    phoneNumber: undefined,
    status: 0,
    deptId: undefined,
    roleIds: [],
    roles: [],
    createTime: "",
    updateTime: "",
    ...partial,
  };
}

describe("user-form-payload", () => {
  it("创建时应省略空的可选字段", () => {
    expect(buildCreateUserPayload({ ...values, password: "abc123" })).toEqual({
      username: "user1",
      nickname: "用户一",
      password: "abc123",
      status: 0,
      roleIds: [],
    });
  });

  it("创建时不应 trim 密码首尾空格", () => {
    expect(
      buildCreateUserPayload({ ...values, password: "  abc123  " }),
    ).toMatchObject({ password: "  abc123  " });
  });

  it("编辑时应显式提交 null / 空数组以清空可选字段", () => {
    expect(buildUpdateUserPayload(values, originalUser())).toEqual({
      username: "user1",
      nickname: "用户一",
      email: null,
      phoneNumber: null,
    });
  });

  it("部门未变化时不提交 deptId，变化时才提交", () => {
    expect(
      buildUpdateUserPayload(
        { ...values, deptId: "2" },
        originalUser({ deptId: "2" }),
      ),
    ).not.toHaveProperty("deptId");

    expect(
      buildUpdateUserPayload(
        { ...values, deptId: "3" },
        originalUser({ deptId: "2" }),
      ).deptId,
    ).toBe("3");
  });

  it("仅修改昵称时不应提交 status / roleIds", () => {
    const payload = buildUpdateUserPayload(
      { ...values, nickname: "新昵称", roleIds: ["2"] },
      originalUser({
        roleIds: ["2"],
        roles: [{ roleId: "2", roleName: "角色" }],
      }),
    );

    expect(payload).toMatchObject({ nickname: "新昵称" });
    expect(payload).not.toHaveProperty("status");
    expect(payload).not.toHaveProperty("roleIds");
  });

  it("状态或角色实际变化时应提交对应字段", () => {
    const payload = buildUpdateUserPayload(
      { ...values, status: "1", roleIds: ["2"] },
      originalUser(),
    );

    expect(payload.status).toBe(1);
    expect(payload.roleIds).toEqual(["2"]);
  });

  it("编辑时不在更新 payload 中提交密码", () => {
    const payload = buildUpdateUserPayload(
      { ...values, password: " newpass " },
      originalUser(),
    );

    expect(payload).not.toHaveProperty("password");
  });
});
