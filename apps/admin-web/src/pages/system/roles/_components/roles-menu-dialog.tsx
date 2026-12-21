import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { getErrorMessage, logError } from "@/lib/api-error";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { DiscardConfirmDialog } from "@/components/crud/discard-confirm-dialog";
import { useVirtualRows } from "@/hooks/use-virtual-rows";
import { collectSubtreeIds } from "@/lib/tree";
import { cn } from "@/lib/utils";
import { assignRoleMenus, getRoleMenus, type SysRole } from "@/services/role";
import { getAllMenus, type SysMenu } from "@/services/menu";
import { MENU_TYPE, STATUS } from "@uniplate/contracts/client";

import {
  collectAncestorIds,
  collectAncestorsWithSelectedDescendant,
  flattenVisibleMenuTree,
  pruneEmptyAncestors,
  type VisibleMenuRow,
} from "./roles-menu-utils";

/** 判断两个 ID 集合内容是否一致 */
function sameIds(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) {
    if (!b.has(id)) return false;
  }
  return true;
}

interface MenuTreeRowProps {
  menu: SysMenu;
  depth: number;
  hasChildren: boolean;
  checked: boolean;
  partiallyChecked: boolean;
  expanded: boolean;
  onToggleChecked: (menu: SysMenu) => void;
  onToggleExpanded: (menuId: string) => void;
}

/**
 * 单行菜单权限
 *
 * memo 化：勾选一个节点时只有状态真正变化的行重渲染，而不是整棵树。
 */
const MenuTreeRow = memo(function MenuTreeRow({
  menu,
  depth,
  hasChildren,
  checked,
  partiallyChecked,
  expanded,
  onToggleChecked,
  onToggleExpanded,
}: MenuTreeRowProps) {
  const checkboxId = `menu-${menu.menuId}`;

  return (
    <div
      className={cn(
        "flex items-center gap-2 rounded-sm px-2 py-1.5 hover:bg-muted/50",
        depth > 0 && "ml-6",
      )}
    >
      <button
        type="button"
        aria-label={expanded ? `折叠${menu.menuName}` : `展开${menu.menuName}`}
        aria-expanded={hasChildren ? expanded : undefined}
        tabIndex={hasChildren ? undefined : -1}
        className={cn(
          "flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted",
          !hasChildren && "invisible",
        )}
        onClick={() => onToggleExpanded(menu.menuId)}
      >
        {expanded ? (
          <ChevronDown className="size-4" />
        ) : (
          <ChevronRight className="size-4" />
        )}
      </button>
      <Checkbox
        id={checkboxId}
        checked={partiallyChecked ? "indeterminate" : checked}
        onCheckedChange={() => onToggleChecked(menu)}
      />
      <label
        htmlFor={checkboxId}
        className="flex-1 cursor-pointer text-sm leading-none"
      >
        <span className="font-medium">{menu.menuName}</span>
        <span className="ml-2 text-muted-foreground text-xs">
          {menu.menuType === MENU_TYPE.DIRECTORY
            ? "目录"
            : menu.menuType === MENU_TYPE.MENU
              ? "菜单"
              : "按钮"}
          {menu.permission ? ` (${menu.permission})` : ""}
          {menu.status !== STATUS.ENABLED && (
            <span className="text-destructive">（已停用）</span>
          )}
        </span>
      </label>
    </div>
  );
});

interface RolesMenuDialogProps {
  open: boolean;
  selectedRole: SysRole | null;
  onClose: () => void;
  onSuccess: () => void;
}

/**
 * 角色菜单权限分配对话框
 *
 * 展示菜单权限树，支持展开/折叠、多选及级联选择子节点。
 * 树按展开状态压平后只渲染可视区行，节点上千时 DOM 数量仍然有界。
 */
export function RolesMenuDialog({
  open,
  selectedRole,
  onClose,
  onSuccess,
}: RolesMenuDialogProps) {
  const [menuTree, setMenuTree] = useState<SysMenu[]>([]);
  const [selectedMenuIds, setSelectedMenuIds] = useState<Set<string>>(
    new Set(),
  );
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [initialSelectedIds, setInitialSelectedIds] = useState<Set<string>>(
    new Set(),
  );
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const requestIdRef = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);

  // 打开时加载菜单树和已选权限
  useEffect(() => {
    if (!open || !selectedRole) {
      requestIdRef.current += 1;
      setMenuTree([]);
      setSelectedMenuIds(new Set());
      setInitialSelectedIds(new Set());
      setExpandedIds(new Set());
      setLoading(false);
      setLoadError(false);
      return;
    }

    const requestId = ++requestIdRef.current;
    const controller = new AbortController();
    setLoading(true);
    setLoadError(false);
    // 先清空旧角色数据，避免快速切换时闪现上一个角色的权限
    setMenuTree([]);
    setSelectedMenuIds(new Set());
    setInitialSelectedIds(new Set());

    Promise.all([
      getAllMenus(controller.signal),
      getRoleMenus(selectedRole.id, controller.signal),
    ])
      .then(([tree, menuIds]) => {
        if (controller.signal.aborted || requestId !== requestIdRef.current) {
          return;
        }

        // 补齐历史数据中缺失的祖先，避免父级未选中时侧栏过滤掉子项
        const nextSelected = new Set(menuIds);
        for (const menuId of menuIds) {
          for (const ancestorId of collectAncestorIds(tree, menuId)) {
            nextSelected.add(ancestorId);
          }
        }
        setMenuTree(tree);
        setSelectedMenuIds(nextSelected);
        setInitialSelectedIds(new Set(nextSelected));
        // 展开所有层级
        const menuAccessors = {
          getId: (item: SysMenu) => item.menuId,
          getLabel: (item: SysMenu) => item.menuName,
          getChildren: (item: SysMenu) => item.children,
        };
        setExpandedIds(
          new Set(
            tree.flatMap((item) => collectSubtreeIds(item, menuAccessors)),
          ),
        );
      })
      .catch(() => {
        if (controller.signal.aborted || requestId !== requestIdRef.current) {
          return;
        }
        setLoadError(true);
        toast.error("加载菜单权限失败");
      })
      .finally(() => {
        if (!controller.signal.aborted && requestId === requestIdRef.current) {
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [open, selectedRole, reloadKey]);

  // 菜单选择切换（级联子节点）
  const handleMenuToggle = useCallback(
    (menuId: string, children?: SysMenu[]) => {
      setSelectedMenuIds((prev) => {
        const next = new Set(prev);
        if (next.has(menuId)) {
          next.delete(menuId);
          const uncheckDescendants = (items: SysMenu[]) => {
            for (const item of items) {
              next.delete(item.menuId);
              if (item.children) uncheckDescendants(item.children);
            }
          };
          if (children) uncheckDescendants(children);
        } else {
          next.add(menuId);
          // 勾选子节点时补齐祖先，否则侧栏按父节点权限过滤后子项不可见
          for (const ancestorId of collectAncestorIds(menuTree, menuId)) {
            next.add(ancestorId);
          }
          const checkDescendants = (items: SysMenu[]) => {
            for (const item of items) {
              next.add(item.menuId);
              if (item.children) checkDescendants(item.children);
            }
          };
          if (children) checkDescendants(children);
        }
        // 取消子项后回收「仅为该子项补齐」的祖先，避免保存后留下空目录
        // （侧栏按可见子节点过滤，空目录会让整组消失，表现为保存成功但无变化）
        return new Set(pruneEmptyAncestors(menuTree, next));
      });
    },
    [menuTree],
  );

  const handleToggleChecked = useCallback(
    (menu: SysMenu) => handleMenuToggle(menu.menuId, menu.children),
    [handleMenuToggle],
  );

  const handleToggleExpanded = useCallback((menuId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(menuId)) next.delete(menuId);
      else next.add(menuId);
      return next;
    });
  }, []);

  // 只保留展开的节点，虚拟化列表是一维的
  const visibleRows = useMemo(
    () => flattenVisibleMenuTree(menuTree, expandedIds),
    [menuTree, expandedIds],
  );

  // 半选状态整体预计算一次，避免每行递归扫描子树（O(n²)）
  const partiallyCheckedIds = useMemo(
    () => collectAncestorsWithSelectedDescendant(menuTree, selectedMenuIds),
    [menuTree, selectedMenuIds],
  );

  const virtualization = useVirtualRows({
    count: visibleRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: 34,
    enabled: !loadError,
    getItemKey: (index) => visibleRows[index]?.item.menuId ?? index,
  });

  const renderRow = (row: VisibleMenuRow) => {
    const checked = selectedMenuIds.has(row.item.menuId);
    return (
      <MenuTreeRow
        menu={row.item}
        depth={row.depth}
        hasChildren={row.hasChildren}
        checked={checked}
        partiallyChecked={!checked && partiallyCheckedIds.has(row.item.menuId)}
        expanded={expandedIds.has(row.item.menuId)}
        onToggleChecked={handleToggleChecked}
        onToggleExpanded={handleToggleExpanded}
      />
    );
  };

  const isDirty = !sameIds(selectedMenuIds, initialSelectedIds);

  const requestClose = () => {
    if (submitting) return;
    if (isDirty) {
      setDiscardOpen(true);
      return;
    }
    onClose();
  };

  const handleSave = async () => {
    if (!selectedRole) return;
    setSubmitting(true);
    try {
      await assignRoleMenus(selectedRole.id, Array.from(selectedMenuIds));
      toast.success("菜单权限分配成功");
      // 当前用户信息/侧栏由父组件按「授权角色是否属于当前用户」统一刷新
      onSuccess();
    } catch (error) {
      logError("分配菜单权限失败", error);
      toast.error(getErrorMessage(error, "分配菜单权限失败"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={(next) => !next && requestClose()}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>分配菜单权限</DialogTitle>
            <DialogDescription>
              为角色「{selectedRole?.roleName}」勾选可访问的菜单和功能权限。
            </DialogDescription>
          </DialogHeader>

          <Separator />

          <div
            ref={scrollRef}
            className="max-h-80 overflow-y-auto"
            data-virtual-viewport
          >
            {loading ? (
              <div className="flex items-center justify-center py-8 text-muted-foreground text-sm">
                加载菜单权限树...
              </div>
            ) : loadError ? (
              <div
                role="alert"
                className="flex flex-col items-center gap-2 py-8 text-destructive text-sm"
              >
                <span>菜单权限加载失败，已禁止保存以免清空现有权限。</span>
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  className="h-auto p-0 text-xs"
                  onClick={() => setReloadKey((value) => value + 1)}
                >
                  重新加载
                </Button>
              </div>
            ) : menuTree.length === 0 ? (
              <div className="flex items-center justify-center py-8 text-muted-foreground text-sm">
                暂无菜单数据
              </div>
            ) : virtualization.mode === "virtual" ? (
              <div
                className="relative"
                style={{ height: virtualization.totalSize }}
              >
                {virtualization.items.map((item) => {
                  const row = visibleRows[item.index];
                  if (!row) return null;
                  return (
                    <div
                      key={row.item.menuId}
                      ref={virtualization.measureElement}
                      data-index={item.index}
                      className="absolute inset-x-0 top-0"
                      style={{ transform: `translateY(${item.start}px)` }}
                    >
                      {renderRow(row)}
                    </div>
                  );
                })}
              </div>
            ) : virtualization.mode === "full" ? (
              visibleRows.map((row) => (
                <div key={row.item.menuId}>{renderRow(row)}</div>
              ))
            ) : null}
          </div>

          <DialogFooter>
            <Button
              variant="outline"
              onClick={requestClose}
              disabled={submitting}
            >
              取消
            </Button>
            <Button
              onClick={() => {
                void handleSave();
              }}
              disabled={submitting || loading || loadError}
            >
              {submitting ? "保存中..." : "保存权限"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <DiscardConfirmDialog
        open={discardOpen}
        onOpenChange={setDiscardOpen}
        onDiscard={onClose}
      />
    </>
  );
}
