import type { ColumnDef } from "@tanstack/react-table";
import { LoaderCircle, Power, PowerOff } from "lucide-react";

import { PermissionGate } from "@/components/permission-gate";
import { SensitiveValue } from "@/components/sensitive-value";
import { createDropdownActionsColumn } from "@/components/crud/actions-column";
import { StatusBadge } from "@/components/crud/status-badge";
import { STATUS } from "@uniplate/contracts/client";
import { PERMISSIONS } from "@/config/permissions";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { formatDateTime, getInitials } from "@/lib/utils";
import type { SysUser } from "@/services/user";

function AvatarCell({ name }: { name: string }) {
  return (
    <Avatar size="lg" className="font-medium">
      <AvatarFallback className="bg-muted text-foreground">
        {getInitials(name)}
      </AvatarFallback>
    </Avatar>
  );
}

export type UserAction = "edit" | "delete";

/** 创建用户列定义 */
export function createUsersColumns(
  onAction: (action: UserAction, user: SysUser) => void,
  permissions?: {
    edit?: string | undefined;
    delete?: string | undefined;
  },
  options?: {
    /** 当前登录用户 ID（隐藏自己的快捷停用按钮，避免误停用自己） */
    currentUserId?: string | undefined;
    /** 当前登录用户是否超管（非超管不展示超管行的编辑/删除入口） */
    currentUserIsAdmin?: boolean | undefined;
    /** 正在切换状态的用户 ID */
    togglingUserId?: string | null | undefined;
    /** 快捷启用/停用回调 */
    onToggleStatus?: ((user: SysUser) => void) | undefined;
  },
): ColumnDef<SysUser>[] {
  return [
    {
      id: "select",
      size: 40,
      header: ({ table }) => (
        <div className="flex items-center justify-center">
          <Checkbox
            aria-label="全选本页用户"
            checked={
              table.getIsAllPageRowsSelected() ||
              (table.getIsSomePageRowsSelected() && "indeterminate")
            }
            onCheckedChange={(value) =>
              table.toggleAllPageRowsSelected(!!value)
            }
          />
        </div>
      ),
      cell: ({ row }) => (
        <div className="flex items-center justify-center">
          <Checkbox
            aria-label={`选择 ${row.original.nickname}`}
            checked={row.getIsSelected()}
            disabled={!row.getCanSelect()}
            onCheckedChange={(value) => row.toggleSelected(!!value)}
          />
        </div>
      ),
      enableHiding: false,
      enableSorting: false,
    },
    {
      accessorKey: "nickname",
      size: 150,
      header: "用户",
      cell: ({ row }) => (
        <div className="flex items-center gap-3">
          <AvatarCell name={row.original.nickname || row.original.username} />
          <div className="min-w-0">
            <div className="truncate font-medium text-foreground text-sm">
              {row.original.nickname}
            </div>
            <div className="truncate text-muted-foreground text-sm">
              {row.original.username}
            </div>
          </div>
        </div>
      ),
    },
    {
      accessorKey: "email",
      size: 180,
      header: "邮箱",
      cell: ({ row }) => (
        <SensitiveValue
          value={row.original.email}
          kind="email"
          scene="user-list"
          field="email"
          targetId={row.original.id}
          permission={PERMISSIONS.systemUserList}
          className="font-mono text-sm"
        />
      ),
    },
    {
      accessorKey: "phoneNumber",
      size: 120,
      header: "手机号",
      cell: ({ row }) => (
        <SensitiveValue
          value={row.original.phoneNumber}
          kind="phone"
          scene="user-list"
          field="phoneNumber"
          targetId={row.original.id}
          permission={PERMISSIONS.systemUserList}
          className="text-sm text-foreground"
        />
      ),
    },
    {
      accessorKey: "deptName",
      size: 100,
      header: "部门",
      cell: ({ row }) => (
        <div className="text-sm text-foreground">
          {row.original.deptName || "-"}
        </div>
      ),
    },
    {
      id: "roles",
      size: 120,
      header: "角色",
      cell: ({ row }) => {
        const roles = row.original.roles;
        return roles?.length ? (
          <div className="flex flex-wrap gap-1">
            {roles.map((r) => (
              <Badge key={r.roleId} variant="secondary" className="font-normal">
                {r.roleName}
              </Badge>
            ))}
          </div>
        ) : (
          <span className="text-sm text-muted-foreground">-</span>
        );
      },
    },
    {
      accessorKey: "status",
      size: 90,
      header: "状态",
      cell: ({ row }) => {
        const isActive = row.original.status === STATUS.ENABLED;
        const isSelf = row.original.id === options?.currentUserId;
        const toggling = options?.togglingUserId === row.original.id;

        return (
          <div className="flex items-center gap-1.5">
            <StatusBadge status={row.original.status} />
            {!isSelf && !row.original.isAdmin && options?.onToggleStatus && (
              <PermissionGate permission={permissions?.edit}>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="size-8 text-muted-foreground hover:text-foreground"
                  aria-label={`${isActive ? "停用" : "启用"}账户 ${row.original.username}`}
                  title={isActive ? "停用账户" : "启用账户"}
                  disabled={options.togglingUserId != null}
                  onClick={() => options.onToggleStatus?.(row.original)}
                >
                  {toggling ? (
                    <LoaderCircle className="size-3.5 animate-spin" />
                  ) : isActive ? (
                    <PowerOff className="size-3.5" />
                  ) : (
                    <Power className="size-3.5" />
                  )}
                </Button>
              </PermissionGate>
            )}
          </div>
        );
      },
    },
    {
      id: "createTime",
      accessorKey: "createTime",
      size: 130,
      header: "创建时间",
      cell: ({ row }) => (
        <div className="text-foreground text-sm">
          {formatDateTime(row.original.createTime)}
        </div>
      ),
    },
    createDropdownActionsColumn<SysUser>({
      getItemLabel: (user) => user.nickname,
      size: 60,
      actions: [
        {
          key: "edit",
          label: "编辑用户",
          permission: permissions?.edit,
          // 非超管对超管行的编辑必然 403，直接隐藏入口
          visible: (user) =>
            !user.isAdmin || options?.currentUserIsAdmin === true,
          onClick: (user) => onAction("edit", user),
        },
        {
          key: "delete",
          label: "删除用户",
          permission: permissions?.delete,
          variant: "destructive",
          visible: (user) =>
            user.id !== options?.currentUserId &&
            (!user.isAdmin || options?.currentUserIsAdmin === true),
          onClick: (user) => onAction("delete", user),
        },
      ],
    }),
  ];
}
