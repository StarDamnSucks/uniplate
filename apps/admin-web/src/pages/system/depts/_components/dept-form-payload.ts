/**
 * @file 部门表单 schema 与提交数据构建
 */
import { z } from "zod";
import { parseStatus } from "@/lib/enum-values";

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const deptFormSchema = z.object({
  deptName: z
    .string()
    .trim()
    .min(1, "请输入部门名称")
    .max(64, "部门名称不能超过64个字符"),
  parentId: z.string(),
  orderNum: z
    .string()
    .regex(/^\d+$/, "排序号必须为非负整数")
    .refine(
      (value) => Number(value) <= 2_147_483_647,
      "排序号不能超过 2147483647",
    ),
  leader: z.string().max(64, "负责人不能超过64个字符"),
  // 与后端 CreateDeptDto 保持一致：只限制长度。
  // 历史数据里的座机/分机号不应阻塞编辑其他字段（与用户表单同处理）。
  phone: z.string().max(18, "联系电话不能超过18个字符"),
  email: z
    .string()
    .max(128, "邮箱不能超过128个字符")
    .refine(
      (value) => !value.trim() || EMAIL_REGEX.test(value.trim()),
      "邮箱格式不正确",
    ),
  status: z.string(),
});

export type DeptFormValues = z.infer<typeof deptFormSchema>;

/** 构建部门提交数据；可空字段用 null 显式清空 */
export function buildDeptPayload(values: DeptFormValues) {
  return {
    deptName: values.deptName.trim(),
    parentId: values.parentId,
    orderNum: Number(values.orderNum),
    leader: values.leader.trim() || null,
    phone: values.phone.trim() || null,
    email: values.email.trim() || null,
    status: parseStatus(values.status),
  };
}
