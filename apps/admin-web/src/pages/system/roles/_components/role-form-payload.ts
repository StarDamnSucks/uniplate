/**
 * @file 角色表单 schema 与提交数据构建
 */
import { z } from "zod";
import { DATA_SCOPE_VALUES } from "@uniplate/contracts/client";
import { parseDataScope, parseStatus } from "@/lib/enum-values";

export const roleFormSchema = z.object({
  roleName: z
    .string()
    .trim()
    .min(1, "请输入角色名称")
    .max(32, "角色名称不能超过32个字符"),
  roleKey: z
    .string()
    .trim()
    .min(1, "请输入权限标识")
    .max(128, "权限标识不能超过128个字符")
    .regex(
      /^[a-zA-Z][a-zA-Z0-9_]*$/,
      "角色标识只能包含字母、数字和下划线，且以字母开头",
    ),
  roleSort: z
    .string()
    .regex(/^\d+$/, "显示顺序必须为非负整数")
    .refine(
      (value) => Number(value) <= 2_147_483_647,
      "显示顺序不能超过 2147483647",
    ),
  dataScope: z
    .string()
    .refine(
      (value) => DATA_SCOPE_VALUES.some((item) => String(item) === value),
      "数据权限范围必须为 1-5",
    ),
  status: z.string(),
  remark: z.string().max(512, "备注不能超过512个字符"),
});

export type RoleFormValues = z.infer<typeof roleFormSchema>;

/**
 * 构建角色提交数据
 *
 * 部门数据权限不再随角色 PATCH 提交，统一通过
 * PUT /sys-roles/:id/depts（system:role:grant）授权。
 */
export function buildRolePayload(
  values: RoleFormValues,
  options: {
    isSystemRole: boolean;
  },
) {
  return {
    roleSort: Number(values.roleSort),
    remark: values.remark.trim() || null,
    ...(options.isSystemRole
      ? {}
      : {
          roleName: values.roleName.trim(),
          roleKey: values.roleKey.trim(),
          dataScope: parseDataScope(values.dataScope),
          status: parseStatus(values.status),
        }),
  };
}
