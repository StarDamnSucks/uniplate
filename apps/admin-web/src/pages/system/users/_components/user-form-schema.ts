/**
 * @file 用户表单校验规则
 */
import { z } from "zod";

import { validatePassword } from "@/lib/password-policy";

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** 用户表单校验规则（编辑时密码可留空） */
export function createUserSchema(isEdit: boolean) {
  return z.object({
    username: z
      .string()
      .trim()
      .min(1, "请输入用户名")
      .max(64, "用户名不能超过64个字符"),
    nickname: z
      .string()
      .trim()
      .min(1, "请输入昵称")
      .max(32, "昵称不能超过32个字符"),
    password: z.string().superRefine((value, ctx) => {
      if (!isEdit && !value) {
        ctx.addIssue({ code: "custom", message: "请输入密码" });
        return;
      }
      const message = validatePassword(value);
      if (message) ctx.addIssue({ code: "custom", message });
    }),
    email: z
      .string()
      .max(128, "邮箱不能超过128个字符")
      .refine(
        (value) => !value.trim() || EMAIL_REGEX.test(value.trim()),
        "邮箱格式不正确",
      ),
    // 与后端 DTO 对齐：仅限制 18 个字符，不强制手机号格式，
    // 避免历史数据中的座机/分机号在编辑其他字段时被拦截。
    phoneNumber: z.string().max(18, "手机号不能超过18个字符"),
    status: z.string(),
    deptId: z.string(),
    roleIds: z.array(z.string()),
  });
}
