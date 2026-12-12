/**
 * @file 角色自定义数据权限部门选择
 */
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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

/** 角色自定义数据权限部门选择区 */
export function RoleDeptScope({
  deptTree,
  selectedDeptIds,
  loading,
  error,
  onToggle,
  onRetry,
}: RoleDeptScopeProps) {
  return (
    <fieldset className="grid gap-2 sm:col-span-2">
      <legend className="text-sm font-medium">自定义部门</legend>
      <p className="text-muted-foreground text-xs">
        该角色仅可查看所选部门的数据（精确匹配，不含子部门）。
      </p>
      <div className="max-h-56 overflow-y-auto rounded-md border p-2">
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
        ) : (
          <div className="space-y-1">
            {flattenTree(deptTree, DEPT_OPTION_TREE_ACCESSORS).map(
              ({ item: dept, level }) => (
                <div
                  key={dept.id}
                  className="flex items-center gap-2"
                  style={treeIndentStyle(level)}
                >
                  <Checkbox
                    id={`role-dept-${dept.id}`}
                    checked={selectedDeptIds.has(dept.id)}
                    onCheckedChange={(checked) =>
                      onToggle(dept.id, checked === true)
                    }
                  />
                  <label
                    htmlFor={`role-dept-${dept.id}`}
                    className="cursor-pointer text-sm"
                  >
                    {dept.deptName}
                  </label>
                </div>
              ),
            )}
          </div>
        )}
      </div>
    </fieldset>
  );
}
