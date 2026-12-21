import type { ColumnDef } from "@tanstack/react-table";

import { createDropdownActionsColumn } from "@/components/crud/actions-column";
import { Badge } from "@/components/ui/badge";
import { formatDateTime } from "@/lib/utils";
import type { SysFeatureFlag } from "@/services/feature-flag";

export type FeatureFlagAction = "edit" | "delete";

/** 创建功能开关列定义 */
export function createFeatureFlagsColumns(
  onAction: (action: FeatureFlagAction, flag: SysFeatureFlag) => void,
  permissions?: {
    edit?: string | undefined;
    delete?: string | undefined;
  },
): ColumnDef<SysFeatureFlag>[] {
  return [
    {
      id: "flagKey",
      accessorKey: "flagKey",
      header: "开关标识",
      size: 200,
      cell: ({ row }) => (
        <Badge className="rounded-sm" variant="outline">
          {row.original.flagKey}
        </Badge>
      ),
    },
    {
      id: "description",
      accessorKey: "description",
      header: "说明",
      size: 220,
      cell: ({ row }) => (
        <span className="text-sm text-muted-foreground">
          {row.original.description || "-"}
        </span>
      ),
    },
    {
      id: "enabled",
      accessorKey: "enabled",
      header: "总开关",
      size: 100,
      cell: ({ row }) => (
        <Badge variant={row.original.enabled ? "default" : "secondary"}>
          {row.original.enabled ? "已开启" : "已关闭"}
        </Badge>
      ),
    },
    {
      id: "rolloutPercent",
      accessorKey: "rolloutPercent",
      header: "灰度比例",
      size: 100,
      cell: ({ row }) => (
        <span className="text-sm">{row.original.rolloutPercent}%</span>
      ),
    },
    {
      id: "whitelist",
      header: "白名单",
      size: 160,
      cell: ({ row }) => (
        <span className="text-sm text-muted-foreground">
          用户 {row.original.targetUserIds.length} / 角色{" "}
          {row.original.targetRoleIds.length}
        </span>
      ),
    },
    {
      id: "updateTime",
      accessorKey: "updateTime",
      header: "更新时间",
      size: 160,
      cell: ({ row }) => (
        <span className="text-sm">
          {formatDateTime(row.original.updateTime)}
        </span>
      ),
    },
    createDropdownActionsColumn<SysFeatureFlag>({
      getItemLabel: (flag) => flag.flagKey,
      getActionLabel: (flag) => `操作 ${flag.flagKey}`,
      actions: [
        {
          key: "edit",
          label: "编辑开关",
          permission: permissions?.edit,
          onClick: (flag) => onAction("edit", flag),
        },
        {
          key: "delete",
          label: "删除开关",
          permission: permissions?.delete,
          variant: "destructive",
          onClick: (flag) => onAction("delete", flag),
        },
      ],
    }),
  ];
}
