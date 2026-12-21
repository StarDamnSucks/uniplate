/**
 * @file 菜单表单 schema 与提交数据构建
 */
import { z } from "zod";

import { parseMenuMeta } from "@/lib/menu-meta";
import { parseMenuType, parseStatus } from "@/lib/enum-values";

/** 后端 metaInfo 字段上限（与 CreateMenuDto 的 @MaxLength 保持一致） */
export const MENU_META_INFO_MAX_LENGTH = 1024;

/**
 * 合并已有 metaInfo 与图标，生成最终提交的 JSON 字符串
 *
 * @param icon - 表单里的图标标识
 * @param baseMetaInfo - 编辑时后端的原始 metaInfo（保留 hidden/cache 等扩展键）
 */
function buildMenuMetaInfo(icon: string, baseMetaInfo?: string | null): string {
  const metaInfo = parseMenuMeta(baseMetaInfo);
  const trimmedIcon = icon.trim();
  if (trimmedIcon) {
    metaInfo["icon"] = trimmedIcon;
  } else {
    delete metaInfo["icon"];
  }
  return JSON.stringify(metaInfo);
}

/**
 * 创建菜单表单 schema
 *
 * 编辑时需要传入已有 metaInfo：整体长度只有把图标合并进去后才能判断，
 * 超限时把错误定位到「图标」字段，而不是让后端报「元信息」。
 */
export function createMenuFormSchema(baseMetaInfo?: string | null) {
  return z
    .object({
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
          (value) =>
            !value.trim() || /^[a-z]+:[a-z]+:[a-z]+$/.test(value.trim()),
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
    })
    .superRefine((values, ctx) => {
      if (
        buildMenuMetaInfo(values.icon, baseMetaInfo).length >
        MENU_META_INFO_MAX_LENGTH
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["icon"],
          message: `图标与已有元信息合计不能超过${MENU_META_INFO_MAX_LENGTH}个字符`,
        });
      }
    });
}

export const menuFormSchema = createMenuFormSchema();

export type MenuFormValues = z.infer<typeof menuFormSchema>;

/** 构建菜单提交数据；可空字段用 null/空串显式清空 */
export function buildMenuPayload(
  values: MenuFormValues,
  options?: { baseMetaInfo?: string | null | undefined },
) {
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
    // 编辑时合并原有 metaInfo，避免覆盖 hidden/cache 等扩展键
    metaInfo: buildMenuMetaInfo(values.icon, options?.baseMetaInfo),
  };
}
