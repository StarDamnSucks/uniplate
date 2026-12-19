import type { ColumnDef } from "@tanstack/react-table";

import { MetaBadge, StatusBadge } from "@/components/crud/status-badge";
import { Badge } from "@/components/ui/badge";
import { createDropdownActionsColumn } from "@/components/crud/actions-column";
import { DATA_SCOPE_META } from "@/lib/meta";
import { formatDateTime } from "@/lib/utils";
import type { SysRole } from "@/services/role";

export type RoleAction = "edit" | "delete" | "assign-menu";

/** 创建角色列定义 */
export function createRolesColumns(
  onAction: (action: RoleAction, role: SysRole) => void,
  permissions?: {
    edit?: string | undefined;
    assign?: string | undefined;
    delete?: string | undefined;
  },
  options?: {
    isAdmin?: boolean | undefined;
    currentRoleKeys?: string[] | undefined;
  },
): ColumnDef<SysRole>[] {
  return [
    {
      id: "roleName",
      accessorKey: "roleName",
      header: "角色名称",
      size: 180,
      minSize: 180,
      cell: ({ row }) => (
        <span className="font-medium text-sm">{row.original.roleName}</span>
      ),
    },
    {
      id: "roleKey",
      accessorKey: "roleKey",
      header: "权限标识",
      size: 150,
      cell: ({ row }) => (
        <Badge className="rounded-sm" variant="outline">
          {row.original.roleKey}
        </Badge>
      ),
    },
    {
      id: "dataScope",
      accessorKey: "dataScope",
      header: "数据权限",
      size: 120,
      cell: ({ row }) => (
        <MetaBadge
          meta={
            DATA_SCOPE_META[row.original.dataScope] ?? {
              label: `级别 ${row.original.dataScope}`,
              className: "border-muted-foreground/30 text-muted-foreground",
            }
          }
        />
      ),
    },
    {
      id: "status",
      accessorKey: "status",
      header: "状态",
      size: 100,
      cell: ({ row }) => <StatusBadge status={row.original.status} />,
    },
    {
      id: "remark",
      accessorKey: "remark",
      header: "备注",
      size: 200,
      cell: ({ row }) => (
        <span className="text-sm text-muted-foreground">
          {row.original.remark || "-"}
        </span>
      ),
    },
    {
      id: "createTime",
      accessorKey: "createTime",
      header: "创建时间",
      size: 160,
      cell: ({ row }) => (
        <span className="text-sm">
          {formatDateTime(row.original.createTime)}
        </span>
      ),
    },
    createDropdownActionsColumn<SysRole>({
      getItemLabel: (role) => role.roleName,
      getActionLabel: (role) => `操作 ${role.roleName}`,
      actions: [
        {
          key: "edit",
          label: "编辑角色",
          permission: permissions?.edit,
          visible: (role) =>
            options?.isAdmin ||
            (!role.isSystem &&
              !options?.currentRoleKeys?.includes(role.roleKey)),
          onClick: (role) => onAction("edit", role),
        },
        {
          key: "assign",
          label: "分配菜单",
          permission: permissions?.assign,
          visible: (role) =>
            options?.isAdmin ||
            (!role.isSystem &&
              !options?.currentRoleKeys?.includes(role.roleKey)),
          onClick: (role) => onAction("assign-menu", role),
        },
        {
          key: "delete",
          label: "删除角色",
          permission: permissions?.delete,
          variant: "destructive",
          visible: (role) =>
            !role.isSystem &&
            (options?.isAdmin ||
              !options?.currentRoleKeys?.includes(role.roleKey)),
          onClick: (role) => onAction("delete", role),
        },
      ],
    }),
  ];
}
