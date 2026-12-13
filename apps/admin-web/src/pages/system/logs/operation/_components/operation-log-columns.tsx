/**
 * @file 操作日志表格列定义
 */
import type { ColumnDef } from "@tanstack/react-table";
import { Eye, Trash2 } from "lucide-react";

import { PermissionGate } from "@/components/permission-gate";
import { PERMISSIONS } from "@/config/permissions";
import { Button } from "@/components/ui/button";
import { MetaBadge } from "@/components/crud/status-badge";
import { BUSINESS_TYPE_META, LOG_STATUS_META } from "@/lib/meta";
import { formatDateTime } from "@/lib/utils";
import type { OperationLog } from "@/services/log";

interface CreateOperationLogColumnsOptions {
  onViewDetail: (log: OperationLog) => void;
  onDelete: (log: OperationLog) => void;
}

/**
 * 操作日志表格列定义
 */
export function createOperationLogColumns({
  onViewDetail,
  onDelete,
}: CreateOperationLogColumnsOptions): ColumnDef<OperationLog>[] {
  return [
    {
      accessorKey: "title",
      header: "标题",
      cell: ({ row }) => (
        <span className="font-medium">{row.original.title}</span>
      ),
    },
    {
      accessorKey: "operName",
      header: "操作人",
      cell: ({ row }) => (
        <span className="text-sm">{row.original.operName || "-"}</span>
      ),
    },
    {
      accessorKey: "businessType",
      header: "业务类型",
      cell: ({ row }) => {
        const meta = BUSINESS_TYPE_META[row.original.businessType];
        return meta ? (
          <MetaBadge meta={meta} />
        ) : (
          `业务 ${row.original.businessType}`
        );
      },
    },
    {
      accessorKey: "status",
      header: "状态",
      cell: ({ row }) => {
        const meta = LOG_STATUS_META[row.original.status];
        return meta ? <MetaBadge meta={meta} /> : "-";
      },
    },
    {
      accessorKey: "operTime",
      header: "操作时间",
      cell: ({ row }) => (
        <span className="text-sm text-muted-foreground">
          {formatDateTime(row.original.operTime)}
        </span>
      ),
    },
    {
      accessorKey: "costTime",
      header: "耗时",
      cell: ({ row }) => (
        <span className="text-sm text-muted-foreground">
          {row.original.costTime} ms
        </span>
      ),
    },
    {
      id: "actions",
      header: "",
      cell: ({ row }) => (
        <div className="flex items-center justify-end gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="查看日志详情"
            onClick={() => onViewDetail(row.original)}
          >
            <Eye />
          </Button>
          <PermissionGate permission={PERMISSIONS.monitorOperlogRemove}>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="text-destructive hover:text-destructive"
              aria-label="删除操作日志"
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
