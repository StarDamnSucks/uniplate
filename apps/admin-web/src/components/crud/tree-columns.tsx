/**
 * @file 树形表格列定义工厂函数
 *
 * 消除 dept-table.tsx 和 menu-table.tsx 中 3 类完全重复的列定义：
 * - createTreeFirstColumn: 展开/折叠首列（35 行 × 2 处）
 * - createStatusColumn: 状态列（17 行 × 2 处）
 * - createTreeActionsColumn: 操作列（38 行 × 2 处）
 *
 * 合计消除 ~180 行重复代码。
 */
import { type ColumnDef } from "@tanstack/react-table";
import { ChevronDown, ChevronRight, Edit, Plus, Trash2 } from "lucide-react";

import { PermissionGate } from "@/components/permission-gate";
import { StatusBadge } from "@/components/crud/status-badge";
import { Button } from "@/components/ui/button";
import { treeIndentStyle } from "@/lib/tree";

/**
 * 创建树形表格首列（展开/折叠 + 名称 + ID）
 *
 * @example
 * ```tsx
 * createTreeFirstColumn({
 *   accessorKey: "deptName",
 *   header: "部门名称",
 *   getName: (d) => d.deptName,
 *   getLabel: "部门",
 *   getId: (d) => d.id,
 * })
 * ```
 */
export function createTreeFirstColumn<
  T extends { children?: T[] | undefined },
>(options: {
  accessorKey: string;
  header: string;
  getName: (item: T) => string;
  getLabel: string;
  getId: (item: T) => string;
}): ColumnDef<T> {
  return {
    id: options.accessorKey,
    accessorKey: options.accessorKey,
    header: () => <span className="pl-10">{options.header}</span>,
    size: 260,
    cell: ({ row }) => (
      <div
        className="flex items-center gap-2"
        style={treeIndentStyle(row.depth)}
      >
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className={
            row.getCanExpand() ? "shrink-0" : "pointer-events-none opacity-0"
          }
          tabIndex={row.getCanExpand() ? 0 : -1}
          aria-hidden={!row.getCanExpand()}
          aria-label={
            row.getIsExpanded()
              ? `折叠${options.getLabel}`
              : `展开${options.getLabel}`
          }
          onClick={(e) => {
            e.stopPropagation();
            row.toggleExpanded();
          }}
        >
          {row.getIsExpanded() ? (
            <ChevronDown className="size-4" />
          ) : (
            <ChevronRight className="size-4" />
          )}
        </Button>
        <div className="flex flex-col gap-0.5 text-left">
          <span className="font-medium text-sm">
            {options.getName(row.original)}
          </span>
          <span className="text-muted-foreground text-xs">
            ID: {String(options.getId(row.original))}
          </span>
        </div>
      </div>
    ),
  };
}

/**
 * 创建状态列（正常/停用徽章）
 *
 * @example
 * ```tsx
 * createStatusColumn()        // 使用默认的 "status" accessorKey
 * createStatusColumn("isActive")  // 自定义 accessorKey
 * ```
 */
export function createStatusColumn<T extends { status: number }>(
  accessorKey: string = "status",
): ColumnDef<T> {
  return {
    id: "status",
    accessorKey,
    header: "状态",
    size: 100,
    cell: ({ row }) => <StatusBadge status={row.original.status} />,
  };
}

/**
 * 创建树形表格操作列（编辑 / 新增子 / 删除）
 *
 * 与 createActionsColumn（平坦表格的编辑+删除双按钮）不同，
 * 树形表格需要第三个"新增子"按钮，故使用独立的工厂函数。
 *
 * @example
 * ```tsx
 * createTreeActionsColumn({
 *   getName: (d) => d.deptName,
 *   onEdit: handleEdit,
 *   onCreateSub: handleCreateSub,
 *   onDelete: handleDeleteClick,
 * })
 * ```
 */
export function createTreeActionsColumn<T>(options: {
  getName: (item: T) => string;
  onEdit: (item: T) => void;
  onCreateSub: (item: T) => void;
  onDelete: (item: T) => void;
  /** 各按钮所需权限码（为空则不校验） */
  editPermission?: string;
  createPermission?: string;
  deletePermission?: string;
  /** 该行是否允许「新增子」（如按钮类型不能作为父节点） */
  canCreateSub?: (item: T) => boolean;
}): ColumnDef<T> {
  return {
    id: "actions",
    header: "",
    size: 108,
    cell: ({ row }) => (
      <div className="flex items-center justify-end gap-1.5">
        <PermissionGate permission={options.editPermission}>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={`编辑${options.getName(row.original)}`}
            onClick={() => options.onEdit(row.original)}
          >
            <Edit />
          </Button>
        </PermissionGate>
        {(!options.canCreateSub || options.canCreateSub(row.original)) && (
          <PermissionGate permission={options.createPermission}>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={`新增子${options.getName(row.original)}`}
              onClick={() => options.onCreateSub(row.original)}
            >
              <Plus />
            </Button>
          </PermissionGate>
        )}
        <PermissionGate permission={options.deletePermission}>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="text-destructive hover:text-destructive"
            aria-label={`删除${options.getName(row.original)}`}
            onClick={() => options.onDelete(row.original)}
          >
            <Trash2 />
          </Button>
        </PermissionGate>
      </div>
    ),
    enableSorting: false,
  };
}
