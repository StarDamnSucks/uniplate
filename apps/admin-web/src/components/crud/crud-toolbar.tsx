import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { Plus, RefreshCw, Search, X } from "lucide-react";

import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CardDescription, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { PermissionGate } from "@/components/permission-gate";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

import type { SearchFieldConfig, StatusFilterOption } from "@/types/crud";
import { LOG_STATUS, STATUS } from "@uniplate/contracts/client";

export type { SearchFieldConfig, StatusFilterOption } from "@/types/crud";

export interface CrudHeaderProps {
  /** 标题 */
  title: string;
  /** 描述 */
  description: string;
  /** 加载中 */
  loading?: boolean;
  /** 显示"新建"按钮 */
  showCreate?: boolean;
  /** 新建按钮文本 */
  createText?: string;
  /** 新建按钮所需权限 */
  createPermission?: string;
  /** 新建回调 */
  onCreate?: () => void;
  /** 刷新回调 */
  onRefresh?: () => void;
  /** 额外工具栏右侧元素 */
  extraActions?: ReactNode;
}

export interface CrudFiltersProps {
  /** 外层间距 */
  className?: string;
  /** 搜索字段配置 */
  searchFields?: SearchFieldConfig[];
  /** 状态筛选配置 */
  statusFilter?:
    | {
        value: string;
        onValueChange: (value: string) => void;
        options?: StatusFilterOption[] | undefined;
      }
    | undefined;
  /** 额外筛选控件（业务类型/公告类型等） */
  extraFilters?: ReactNode;
  /** 清空筛选回调 */
  onClearFilters?: () => void;
  /** 已选数量 */
  selectedCount?: number;
  /** 已选标签（可删除） */
  selectedTags?: Array<{ key: string; label: string; onRemove: () => void }>;
}

/** 通用状态筛选选项（正常/停用） */
export const DEFAULT_STATUS_OPTIONS: StatusFilterOption[] = [
  { value: "All", label: "全部状态" },
  { value: String(STATUS.ENABLED), label: "正常" },
  { value: String(STATUS.DISABLED), label: "停用" },
];

/** 日志状态筛选选项（成功/失败） */
export const LOG_STATUS_OPTIONS: StatusFilterOption[] = [
  { value: "All", label: "全部状态" },
  { value: String(LOG_STATUS.SUCCESS), label: "成功" },
  { value: String(LOG_STATUS.FAILED), label: "失败" },
];

/**
 * CRUD 页头
 *
 * 渲染为扁平 fragment，直接放在 CardHeader 内：
 * CardTitle + CardDescription + 动作区（普通 div，data-slot="card-action"）。
 */
export const CrudHeader = memo(function CrudHeader({
  title,
  description,
  loading = false,
  showCreate = true,
  createText = "新建",
  createPermission,
  onCreate,
  onRefresh,
  extraActions,
}: CrudHeaderProps) {
  const hasActions =
    Boolean(extraActions) ||
    Boolean(onRefresh) ||
    (showCreate && Boolean(onCreate));

  return (
    <>
      <CardTitle className="text-xl leading-none">{title}</CardTitle>
      <CardDescription className="max-w-prose text-pretty leading-snug">
        {description}
      </CardDescription>
      {hasActions && (
        <div
          data-slot="card-action"
          className="col-start-1 row-start-auto flex w-full flex-wrap justify-start gap-2 justify-self-stretch md:col-start-2 md:row-span-2 md:row-start-1 md:w-auto md:flex-nowrap md:justify-end md:justify-self-end"
        >
          {extraActions}
          {onRefresh && (
            <Button
              variant="outline"
              size="sm"
              onClick={onRefresh}
              disabled={loading}
            >
              <RefreshCw className="size-4" />
              刷新
            </Button>
          )}
          {showCreate && onCreate && (
            <PermissionGate permission={createPermission}>
              <Button size="sm" onClick={onCreate}>
                <Plus className="size-4" />
                {createText}
              </Button>
            </PermissionGate>
          )}
        </div>
      )}
    </>
  );
});

/**
 * 单个搜索输入框
 *
 * 输入值由组件自身持有，只在本地重渲染，避免父页面（表格、行、单元格）
 * 每次都因按键重渲染；防抖与远程同步仍由父级 onChange 负责。
 */
const CrudSearchInput = memo(function CrudSearchInput({
  fieldKey,
  placeholder,
  value,
  resetToken,
  onChange,
}: {
  fieldKey: string;
  placeholder: string;
  value: string;
  resetToken?: number | undefined;
  onChange: (value: string) => void;
}) {
  const [localValue, setLocalValue] = useState(value);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  // 外部清空筛选/回填参数时同步到本地输入。
  // 依赖 resetToken：清空时受控值前后都可能是空串，单靠 value 变化不会触发。
  useEffect(() => {
    setLocalValue(value);
  }, [value, resetToken]);
  return (
    <div key={fieldKey} className="relative min-w-40 flex-1 md:max-w-xs">
      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        className="h-7 pl-9 text-sm"
        aria-label={placeholder}
        placeholder={placeholder}
        value={localValue}
        onChange={(e) => {
          setLocalValue(e.target.value);
          onChangeRef.current(e.target.value);
        }}
      />
    </div>
  );
});

/**
 * CRUD 筛选行
 *
 * 放在 CardContent 顶部，包含搜索、状态筛选、额外筛选、清空与已选信息。
 * 无任何筛选/已选/清空内容时返回 null，避免空行占位。
 */
export const CrudFilters = memo(function CrudFilters({
  className,
  searchFields = [],
  statusFilter,
  extraFilters,
  onClearFilters,
  selectedCount,
  selectedTags,
}: CrudFiltersProps) {
  const tags = selectedTags ?? [];
  const hasFilters =
    searchFields.length > 0 ||
    Boolean(statusFilter) ||
    Boolean(extraFilters) ||
    Boolean(onClearFilters) ||
    (selectedCount !== undefined && selectedCount > 0) ||
    tags.length > 0;

  if (!hasFilters) return null;

  return (
    <div className={cn("flex flex-wrap items-center gap-3", className)}>
      {searchFields.map((field) => (
        <CrudSearchInput
          key={field.key}
          fieldKey={field.key}
          placeholder={field.placeholder}
          value={field.value}
          resetToken={field.resetToken}
          onChange={field.onChange}
        />
      ))}

      {extraFilters}

      {statusFilter && (
        <Select
          value={statusFilter.value}
          onValueChange={statusFilter.onValueChange}
        >
          <SelectTrigger size="sm" className="w-40" aria-label="状态筛选">
            <span className="text-muted-foreground">状态:</span>
            <SelectValue placeholder="全部状态" />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {(statusFilter.options ?? DEFAULT_STATUS_OPTIONS).map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      )}

      {onClearFilters && (
        <Button variant="ghost" size="sm" onClick={onClearFilters}>
          清空筛选
        </Button>
      )}

      {selectedCount !== undefined && selectedCount > 0 && (
        <div className="flex items-center text-muted-foreground text-sm">
          已选 {selectedCount} 条
        </div>
      )}

      {tags.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {tags.map((tag) => (
            <Badge key={tag.key} variant="secondary" className="gap-1 pr-1">
              {tag.label}
              <button
                type="button"
                aria-label={`移除 ${tag.label}`}
                className="ml-1 rounded-full outline-hidden hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                onClick={tag.onRemove}
              >
                <X className="size-3" />
              </button>
            </Badge>
          ))}
        </div>
      )}
    </div>
  );
});
