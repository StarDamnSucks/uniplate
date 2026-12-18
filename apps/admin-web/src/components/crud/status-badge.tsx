/**
 * @file 通用状态/类型徽章组件
 *
 * 封装 CRUD 页面中重复的状态 Badge 渲染模式。
 * 提供标准状态徽章（正常/停用）和可自定义的通用徽章。
 */
import { memo } from "react";
import { Badge } from "@/components/ui/badge";
import type { StatusMeta } from "@/lib/meta";
import { cn } from "@/lib/utils";
import { STATUS } from "@uniplate/contracts/client";

/** 标准状态选项 */
const STANDARD_STATUS_META: Record<number, StatusMeta> = {
  [STATUS.ENABLED]: {
    label: "正常",
    className: "border-success/30 text-success",
  },
  [STATUS.DISABLED]: {
    label: "停用",
    className: "border-muted-foreground/30 text-muted-foreground",
  },
} as const;

interface StatusBadgeProps {
  /** 状态值（0 或 1），用于自动选择标准状态 */
  status: number;
  /** 自定义状态元数据映射（覆盖 STANDARD_STATUS_META） */
  metaMap?: Record<number, StatusMeta>;
  /** 自定义类名 */
  className?: string;
}

/**
 * 标准状态徽章
 *
 * 根据 status（0/1）自动显示"正常"/"停用"颜色徽章。
 * 可通过 metaMap 自定义状态标签和样式。
 *
 * @example
 * ```tsx
 * <StatusBadge status={1} /> // 绿色"正常"
 * <StatusBadge status={0} /> // 灰色"停用"
 * ```
 */
export const StatusBadge = memo(function StatusBadge({
  status,
  metaMap,
  className,
}: StatusBadgeProps) {
  const meta = (metaMap ?? STANDARD_STATUS_META)[status];

  if (!meta) {
    return (
      <Badge
        variant="outline"
        className={cn(
          "border-muted-foreground/30 text-muted-foreground",
          className,
        )}
      >
        {status}
      </Badge>
    );
  }

  return (
    <Badge variant="outline" className={cn(meta.className, className)}>
      {meta.label}
    </Badge>
  );
});

/**
 * 通用元数据徽章
 *
 * 通过 meta 对象自定义标签和样式。
 *
 * @example
 * ```tsx
 * <MetaBadge
 *   meta={{ label: "正常", className: "border-success/30 text-success" }}
 * />
 * ```
 */
export const MetaBadge = memo(function MetaBadge({
  meta,
  className,
}: {
  meta: StatusMeta;
  className?: string;
}) {
  return (
    <Badge variant="outline" className={cn(meta.className, className)}>
      {meta.label}
    </Badge>
  );
});
