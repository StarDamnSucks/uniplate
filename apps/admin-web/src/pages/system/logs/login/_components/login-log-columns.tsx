/**
 * @file 登录日志表格列定义
 */
import type { ColumnDef } from "@tanstack/react-table";
import { Trash2 } from "lucide-react";

import { PermissionGate } from "@/components/permission-gate";
import { SensitiveValue } from "@/components/sensitive-value";
import { PERMISSIONS } from "@/config/permissions";
import { Button } from "@/components/ui/button";
import { MetaBadge } from "@/components/crud/status-badge";
import { LOGIN_STATUS_META, getStatusMeta } from "@/lib/meta";
import { formatDateTime } from "@/lib/utils";
import type { LoginLog } from "@/services/log";

interface CreateLoginLogColumnsOptions {
  onDelete: (log: LoginLog) => void;
}

/**
 * 登录日志表格列定义
 */
export function createLoginLogColumns({
  onDelete,
}: CreateLoginLogColumnsOptions): ColumnDef<LoginLog>[] {
  return [
    {
      accessorKey: "username",
      header: "用户名",
      cell: ({ row }) => (
        <span className="font-medium">{row.original.username}</span>
      ),
    },
    {
      accessorKey: "ipaddr",
      header: "IP 地址",
      cell: ({ row }) => (
        <SensitiveValue
          value={row.original.ipaddr}
          kind="ip"
          scene="login-log"
          field="ipAddress"
          targetId={row.original.id}
          permission={PERMISSIONS.monitorLogininforList}
          className="font-mono text-sm"
        />
      ),
    },
    {
      accessorKey: "loginLocation",
      header: "登录地点",
      cell: ({ row }) => (
        <span className="text-sm text-muted-foreground">
          {row.original.loginLocation || "-"}
        </span>
      ),
    },
    {
      accessorKey: "browser",
      header: "浏览器",
      cell: ({ row }) => (
        <span className="text-sm text-muted-foreground">
          {row.original.browser || "-"}
        </span>
      ),
    },
    {
      accessorKey: "os",
      header: "系统",
      cell: ({ row }) => (
        <span className="text-sm text-muted-foreground">
          {row.original.os || "-"}
        </span>
      ),
    },
    {
      accessorKey: "status",
      header: "状态",
      cell: ({ row }) => {
        return (
          <MetaBadge
            meta={getStatusMeta(LOGIN_STATUS_META, row.original.status)}
          />
        );
      },
    },
    {
      accessorKey: "msg",
      header: "消息",
      cell: ({ row }) => (
        <span className="line-clamp-2 text-sm text-muted-foreground">
          {row.original.msg || "-"}
        </span>
      ),
    },
    {
      accessorKey: "loginTime",
      header: "登录时间",
      cell: ({ row }) => (
        <span className="text-sm text-muted-foreground">
          {formatDateTime(row.original.loginTime)}
        </span>
      ),
    },
    {
      id: "actions",
      header: "",
      cell: ({ row }) => (
        <div className="flex items-center justify-end gap-1">
          <PermissionGate permission={PERMISSIONS.monitorLogininforRemove}>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="text-destructive hover:text-destructive"
              aria-label="删除登录日志"
              onClick={() => onDelete(row.original)}
            >
              <Trash2 />
            </Button>
          </PermissionGate>
        </div>
      ),
      enableSorting: false,
    },
  ];
}
