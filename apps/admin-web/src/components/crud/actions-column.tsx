/**
 * @file 通用操作列工厂函数
 *
 * 提供统一的列定义生成函数，消除各 CRUD 页面中重复的"编辑/删除"操作列模式。
 * 支持扩展额外的操作按钮。
 */
import { type ColumnDef } from "@tanstack/react-table";
import { Edit, MoreHorizontal, Trash2 } from "lucide-react";

import { PermissionGate } from "@/components/permission-gate";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/** 操作列按钮配置 */
export interface ActionButton<T> {
  /** 按钮标签（aria-label 用） */
  label: string;
  /** 图标组件（extraActions 使用；编辑/删除有默认图标） */
  icon?: React.ReactNode;
  /** 点击回调 */
  onClick: (item: T) => void;
  /** 按钮样式变体 */
  variant?: "ghost" | "destructive" | "default" | undefined;
  /** 额外类名 */
  className?: string | undefined;
  /** 所需权限码（为空则不校验） */
  permission?: string | undefined;
}

/**
 * 创建通用操作列
 *
 * 生成包含编辑/删除按钮的列定义，支持扩展额外的操作按钮。
 * 按钮顺序：编辑 → 扩展按钮 → 删除
 *
 * @param options.edit - 编辑配置
 * @param options.edit.label - 编辑按钮 aria-label（如 "编辑用户"）
 * @param options.edit.onClick - 编辑回调
 * @param options.delete - 删除配置
 * @param options.delete.label - 删除按钮 aria-label（如 "删除用户"）
 * @param options.delete.onClick - 删除回调
 * @param options.extraActions - 额外的操作按钮（在编辑和删除之间插入）
 * @param options.label - 列头标签（默认空字符串）
 * @returns ColumnDef 配置对象
 *
 * @example
 * ```tsx
 * createActionsColumn<SysUser>({
 *   edit: { label: "编辑用户", onClick: (user) => dialog.openEdit(user) },
 *   delete: { label: "删除用户", onClick: (user) => dialog.openDelete(user) },
 * })
 * ```
 */
export function createActionsColumn<T>(options: {
  edit?: ActionButton<T>;
  delete?: ActionButton<T>;
  extraActions?: ActionButton<T>[];
  label?: string;
}): ColumnDef<T> {
  const { edit, delete: del, extraActions = [], label = "" } = options;

  return {
    id: "actions",
    header: () => <div className="text-right">{label}</div>,
    cell: ({ row }) => {
      const item = row.original;
      return (
        <div className="flex items-center justify-end gap-1.5">
          {edit && (
            <PermissionGate permission={edit.permission}>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={edit.label}
                onClick={() => edit.onClick(item)}
              >
                <Edit />
              </Button>
            </PermissionGate>
          )}

          {extraActions.map((action, index) => (
            <PermissionGate key={index} permission={action.permission}>
              <Button
                type="button"
                variant={action.variant ?? "ghost"}
                size="icon"
                aria-label={action.label}
                className={action.className}
                onClick={() => action.onClick(item)}
              >
                {action.icon}
              </Button>
            </PermissionGate>
          ))}

          {del && (
            <PermissionGate permission={del.permission}>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="text-destructive hover:text-destructive"
                aria-label={del.label}
                onClick={() => del.onClick(item)}
              >
                <Trash2 />
              </Button>
            </PermissionGate>
          )}
        </div>
      );
    },
    enableSorting: false,
  };
}

/** 下拉操作项配置 */
export interface DropdownActionItem<T> {
  /** 唯一 key */
  key: string;
  /** 菜单项文案 */
  label: string;
  /** 点击回调 */
  onClick: (item: T) => void;
  /** 所需权限码（为空则不校验） */
  permission?: string | undefined;
  /** 菜单项样式变体 */
  variant?: "default" | "destructive" | undefined;
  /** 是否展示（如系统内置角色不可删除） */
  visible?: (item: T) => boolean;
}

/**
 * 创建下拉操作列
 *
 * 用于操作项较多、不适合并排展示按钮的表格（用户、角色等）。
 */
export function createDropdownActionsColumn<T>(options: {
  /** 行级无障碍名称（如角色名、用户名） */
  getItemLabel: (item: T) => string;
  /** 自定义触发器无障碍名称，默认 `${getItemLabel(item)} 的操作` */
  getActionLabel?: (item: T) => string;
  actions: DropdownActionItem<T>[];
  headerLabel?: string;
  size?: number;
}): ColumnDef<T> {
  const permissions = options.actions
    .map((action) => action.permission)
    .filter((permission): permission is string => Boolean(permission));

  return {
    id: "actions",
    size: options.size ?? 70,
    header: () => (
      <div className="text-right">{options.headerLabel ?? "操作"}</div>
    ),
    cell: ({ row }) => {
      const item = row.original;
      const visibleActions = options.actions.filter(
        (action) => !action.visible || action.visible(item),
      );
      if (visibleActions.length === 0) return null;

      return (
        <div className="text-right">
          <PermissionGate anyOf={permissions}>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  aria-label={
                    options.getActionLabel
                      ? options.getActionLabel(item)
                      : `${options.getItemLabel(item)} 的操作`
                  }
                  className="rounded-md text-muted-foreground hover:bg-muted/50"
                  size="icon"
                  variant="ghost"
                >
                  <MoreHorizontal className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {visibleActions.map((action) => (
                  <PermissionGate
                    key={action.key}
                    permission={action.permission}
                  >
                    <DropdownMenuItem
                      variant={action.variant}
                      onClick={() => action.onClick(item)}
                    >
                      {action.label}
                    </DropdownMenuItem>
                  </PermissionGate>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </PermissionGate>
        </div>
      );
    },
    enableHiding: false,
    enableSorting: false,
  };
}
