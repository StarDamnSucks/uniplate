/**
 * @file 角色自定义数据权限部门选择
 */
import { memo, useMemo, useRef } from "react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useVirtualRows } from "@/hooks/use-virtual-rows";
import { flattenTree, treeIndentStyle } from "@/lib/tree";
import { DEPT_OPTION_TREE_ACCESSORS } from "@/lib/tree-accessors";
import type { SysDeptOption } from "@/services/dept";

interface RoleDeptScopeProps {
  deptTree: SysDeptOption[];
  selectedDeptIds: Set<string>;
  loading: boolean;
  error: boolean;
  onToggle: (deptId: string, checked: boolean) => void;
  onRetry: () => void;
}

interface DeptScopeRowProps {
  dept: SysDeptOption;
  level: number;
  checked: boolean;
  onToggle: (deptId: string, checked: boolean) => void;
}

/** 单行部门选项；memo 避免勾选一个部门时整棵树重渲染 */
const DeptScopeRow = memo(function DeptScopeRow({
  dept,
  level,
  checked,
  onToggle,
}: DeptScopeRowProps) {
  const checkboxId = `role-dept-${dept.id}`;
  return (
    <div
      className="flex items-center gap-2 py-0.5"
      style={treeIndentStyle(level)}
    >
      <Checkbox
        id={checkboxId}
        checked={checked}
        onCheckedChange={(value) => onToggle(dept.id, value === true)}
      />
      <label htmlFor={checkboxId} className="cursor-pointer text-sm">
        {dept.deptName}
      </label>
    </div>
  );
});

/** 角色自定义数据权限部门选择区 */
export function RoleDeptScope({
  deptTree,
  selectedDeptIds,
  loading,
  error,
  onToggle,
  onRetry,
}: RoleDeptScopeProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  // 部门选择区始终全展开：先压平一次，虚拟化与全量渲染共用
  const flatDepts = useMemo(
    () => flattenTree(deptTree, DEPT_OPTION_TREE_ACCESSORS),
    [deptTree],
  );
  const virtualization = useVirtualRows({
    count: flatDepts.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: 28,
    enabled: !error,
    getItemKey: (index) => flatDepts[index]?.id ?? index,
  });

  return (
    <fieldset className="grid gap-2 sm:col-span-2">
      <legend className="text-sm font-medium">自定义部门</legend>
      <p className="text-muted-foreground text-xs">
        该角色仅可查看所选部门的数据（精确匹配，不含子部门）。
      </p>
      <div
        ref={scrollRef}
        className="max-h-56 overflow-y-auto rounded-md border border-border p-2"
        data-virtual-viewport
      >
        {loading ? (
          <p className="text-muted-foreground p-2 text-sm">加载中...</p>
        ) : error ? (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-2 p-2 text-destructive text-sm"
          >
            <span>部门数据加载失败。</span>
            <Button
              type="button"
              variant="link"
              size="sm"
              className="h-auto p-0 text-xs"
              onClick={onRetry}
            >
              重新加载
            </Button>
          </div>
        ) : deptTree.length === 0 ? (
          <p className="text-muted-foreground p-2 text-sm">暂无可选部门</p>
        ) : virtualization.mode === "virtual" ? (
          <div
            className="relative"
            style={{ height: virtualization.totalSize }}
          >
            {virtualization.items.map((item) => {
              const row = flatDepts[item.index];
              if (!row) return null;
              return (
                <div
                  key={row.id}
                  ref={virtualization.measureElement}
                  data-index={item.index}
                  className="absolute inset-x-0 top-0"
                  style={{ transform: `translateY(${item.start}px)` }}
                >
                  <DeptScopeRow
                    dept={row.item}
                    level={row.level}
                    checked={selectedDeptIds.has(row.id)}
                    onToggle={onToggle}
                  />
                </div>
              );
            })}
          </div>
        ) : virtualization.mode === "full" ? (
          flatDepts.map(({ item: dept, id, level }) => (
            <DeptScopeRow
              key={id}
              dept={dept}
              level={level}
              checked={selectedDeptIds.has(id)}
              onToggle={onToggle}
            />
          ))
        ) : null}
      </div>
    </fieldset>
  );
}
