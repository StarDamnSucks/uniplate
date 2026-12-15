import { describe, expect, it } from "vitest";

import { createUserSchema } from "../_components/user-form-schema";

function values(partial: Record<string, unknown> = {}) {
  return {
    username: "user",
    nickname: "用户",
    password: "",
    email: "",
    phoneNumber: "",
    status: "1",
    deptId: "",
    roleIds: [],
    ...partial,
  };
}

function messages(isEdit: boolean, partial: Record<string, unknown>) {
  const result = createUserSchema(isEdit).safeParse(values(partial));
  return result.success
    ? []
    : result.error.issues.map((issue) => issue.message);
}

describe("createUserSchema", () => {
  it("创建时密码必填", () => {
    expect(messages(false, { password: "" })).toContain("请输入密码");
  });

  it("编辑时密码可留空", () => {
    expect(messages(true, { password: "" })).toEqual([]);
  });

  it("校验密码长度、字母、数字与字节上限", () => {
    expect(messages(false, { password: "a1" })).toContain("密码至少8个字符");
    expect(messages(false, { password: "12345678" })).toContain(
      "密码必须包含字母",
    );
    expect(messages(false, { password: "abcdefgh" })).toContain(
      "密码必须包含数字",
    );
    expect(messages(false, { password: `${"密".repeat(25)}a1` })).toContain(
      "密码不能超过72字节",
    );
  });

  it("邮箱与手机号允许为空，并对齐后端长度限制", () => {
    expect(messages(true, { email: "", phoneNumber: "" })).toEqual([]);
    expect(messages(true, { email: "bad-email" })).toContain("邮箱格式不正确");
    // 后端 @IsEmail 不接受连续点/单字符 TLD；前端不能比后端宽松
    expect(messages(true, { email: "a@b..c" })).toContain("邮箱格式不正确");
    expect(messages(true, { email: "a@b.c" })).toContain("邮箱格式不正确");
    expect(messages(true, { email: "a@b.co" })).toEqual([]);
    // 后端只限制 18 字符，历史座机/分机号应可在 UI 保存
    expect(messages(true, { phoneNumber: "010-88888888" })).toEqual([]);
    expect(messages(true, { phoneNumber: "1".repeat(19) })).toContain(
      "手机号不能超过18个字符",
    );
    expect(messages(true, { email: `${"a".repeat(130)}@b.com` })).toContain(
      "邮箱不能超过128个字符",
    );
  });

  it("用户名与昵称应与后端 DTO 保持一致的长度上限", () => {
    expect(messages(true, { username: "a".repeat(65) })).toContain(
      "用户名不能超过64个字符",
    );
    expect(messages(true, { nickname: "昵".repeat(33) })).toContain(
      "昵称不能超过32个字符",
    );
  });
});
