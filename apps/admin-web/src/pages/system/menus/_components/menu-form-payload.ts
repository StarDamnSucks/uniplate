/**
 * @file 菜单表单 schema 与提交数据构建
 */
import { z } from "zod";

import { parseMenuMeta } from "@/lib/menu-meta";
import { parseMenuType, parseStatus } from "@/lib/enum-values";

export const menuFormSchema = z.object({
  menuName: z
    .string()
    .trim()
    .min(1, "请输入菜单名称")
    .max(64, "菜单名称不能超过64个字符"),
  menuType: z.string(),
  parentId: z.string(),
  routerName: z.string().max(255, "路由名称不能超过255个字符"),
  path: z
    .string()
    .max(255, "路由路径不能超过255个字符")
    .refine(
      (value) => !/^(javascript|data|vbscript):/i.test(value.trim()),
      "路由路径不能使用 javascript:/data:/vbscript: 等危险协议",
    ),
  permission: z
    .string()
    .max(128, "权限标识不能超过128个字符")
    .refine(
      (value) => !value.trim() || /^[a-z]+:[a-z]+:[a-z]+$/.test(value.trim()),
      "权限标识格式必须为 module:resource:action（如 system:menu:add）",
    ),
  // 图标是 metaInfo（后端上限 1024）里的一个键：
  // 图标本身放宽到 1024 会让整体 metaInfo 超限，错误却落在「元信息」字段上，
  // 表单无法定位。这里收紧到图标标识的合理长度（内置图标最长 20）。
  icon: z.string().max(64, "图标标识不能超过64个字符"),
  orderNum: z
    .string()
    .regex(/^\d+$/, "排序号必须为非负整数")
    .refine(
      (value) => Number(value) <= 2_147_483_647,
      "排序号不能超过 2147483647",
    ),
  status: z.string(),
  remark: z.string().max(256, "备注不能超过256个字符"),
});

export type MenuFormValues = z.infer<typeof menuFormSchema>;

/** 构建菜单提交数据；可空字段用 null/空串显式清空 */
export function buildMenuPayload(
  values: MenuFormValues,
  options?: { baseMetaInfo?: string | null },
) {
  // 编辑时合并原有 metaInfo，避免覆盖 hidden/cache 等扩展键
  const metaInfo = parseMenuMeta(options?.baseMetaInfo);
  const icon = values.icon.trim();
  if (icon) {
    metaInfo.icon = icon;
  } else {
    delete metaInfo.icon;
  }

  return {
    menuName: values.menuName.trim(),
    menuType: parseMenuType(values.menuType),
    parentId: values.parentId,
    routerName: values.routerName.trim(),
    path: values.path.trim() || null,
    permission: values.permission.trim() || null,
    orderNum: Number(values.orderNum),
    status: parseStatus(values.status),
    remark: values.remark.trim() || null,
    metaInfo: JSON.stringify(metaInfo),
  };
}
