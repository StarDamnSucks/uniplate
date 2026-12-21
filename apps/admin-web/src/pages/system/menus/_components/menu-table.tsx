import { useCallback, useEffect, useMemo, useState } from "react";

import {
  getCoreRowModel,
  getExpandedRowModel,
  type ExpandedState,
  useReactTable,
} from "@tanstack/react-table";

import { Badge } from "@/components/ui/badge";
import { CrudPage } from "@/components/crud/crud-page";
import { PERMISSIONS } from "@/config/permissions";
import { DataTable } from "@/components/crud/data-table";
import { CrudFilters } from "@/components/crud/crud-toolbar";
import { DeleteConfirmDialog } from "@/components/crud/delete-confirm-dialog";
import {
  createStatusColumn,
  createTreeActionsColumn,
  createTreeFirstColumn,
} from "@/components/crud/tree-columns";
import { useCrudDialog } from "@/hooks/use-crud-dialog";
import { useDeleteHandler } from "@/hooks/use-delete-handler";
import { deleteMenu, type SysMenu } from "@/services/menu";
import { filterTree } from "@/lib/tree";
import { MENU_TYPE } from "@uniplate/contracts/client";

import { MENU_TREE_ACCESSORS } from "./menu-form-utils";
import { MenuFormDialog } from "./menu-form-dialog";

interface MenuTableProps {
  menus: SysMenu[];
  loading: boolean;
  error?: string | null;
  onRefresh: () => void;
}

function formatMenuType(menuType: number) {
  return menuType === MENU_TYPE.DIRECTORY
    ? "目录"
    : menuType === MENU_TYPE.MENU
      ? "菜单"
      : "按钮";
}

/** 递归过滤菜单树，保留命中节点的祖先 */
function filterMenuTree(menus: SysMenu[], keyword: string): SysMenu[] {
  const normalized = keyword.trim().toLowerCase();
  if (!normalized) return menus;

  return filterTree(
    menus,
    (menu) =>
      [menu.menuName, menu.path, menu.permission, menu.routerName].some(
        (value) => (value ?? "").toLowerCase().includes(normalized),
      ),
    MENU_TREE_ACCESSORS,
  );
}

export function MenuTable({
  menus,
  loading,
  error,
  onRefresh,
}: MenuTableProps) {
  const dialog = useCrudDialog<SysMenu>();
  const [expanded, setExpanded] = useState<ExpandedState>({});
  const [searchName, setSearchName] = useState("");
  const [createSubParent, setCreateSubParent] = useState<SysMenu | null>(null);

  const filteredMenus = useMemo(
    () => filterMenuTree(menus, searchName),
    [menus, searchName],
  );

  // 进入搜索时展开全部节点，清空搜索时恢复折叠
  const hasSearch = searchName.trim().length > 0;
  useEffect(() => {
    setExpanded(hasSearch ? true : {});
  }, [hasSearch]);

  const handleEdit = useCallback(
    (menu: SysMenu) => dialog.openEdit(menu),
    [dialog],
  );
  const handleCreateSub = useCallback(
    (menu: SysMenu) => {
      setCreateSubParent(menu);
      dialog.openCreate();
    },
    [dialog],
  );
  const handleDeleteClick = useCallback(
    (menu: SysMenu) => dialog.openDelete(menu),
    [dialog],
  );

  const handleDelete = useDeleteHandler({
    deleteApi: deleteMenu,
    selected: dialog.selected,
    setSubmitting: dialog.setSubmitting,
    close: dialog.close,
    onRefresh,
    entityName: "菜单",
    getId: (item) => item.menuId,
  });

  const columns = useMemo(
    () => [
      createTreeFirstColumn<SysMenu>({
        accessorKey: "menuName",
        header: "菜单名称",
        getName: (m) => m.menuName,
        getLabel: "菜单",
        getId: (m) => m.menuId,
      }),
      {
        id: "menuType",
        accessorKey: "menuType" as const,
        header: "类型",
        size: 100,
        cell: ({ row }: { row: { original: SysMenu } }) => (
          <Badge variant="outline">
            {formatMenuType(row.original.menuType)}
          </Badge>
        ),
      },
      {
        id: "path",
        accessorKey: "path" as const,
        header: "路径",
        size: 180,
        cell: ({ row }: { row: { original: SysMenu } }) => (
          <span className="text-sm text-muted-foreground">
            {row.original.path || "-"}
          </span>
        ),
      },
      {
        id: "permission",
        accessorKey: "permission" as const,
        header: "权限标识",
        size: 200,
        cell: ({ row }: { row: { original: SysMenu } }) => (
          <span className="text-sm text-muted-foreground">
            {row.original.permission || "-"}
          </span>
        ),
      },
      {
        id: "orderNum",
        accessorKey: "orderNum" as const,
        header: "排序",
        size: 90,
        cell: ({ row }: { row: { original: SysMenu } }) => (
          <span className="text-sm">{row.original.orderNum}</span>
        ),
      },
      createStatusColumn<SysMenu>(),
      createTreeActionsColumn<SysMenu>({
        getName: (m) => m.menuName,
        onEdit: handleEdit,
        onCreateSub: handleCreateSub,
        onDelete: handleDeleteClick,
        editPermission: PERMISSIONS.systemMenuEdit,
        createPermission: PERMISSIONS.systemMenuAdd,
        deletePermission: PERMISSIONS.systemMenuRemove,
        // 按钮不能作为父节点：挂到按钮下的菜单永远不会出现在侧栏
        canCreateSub: (menu) => menu.menuType !== 2,
      }),
    ],
    [handleEdit, handleCreateSub, handleDeleteClick],
  );

  const table = useReactTable({
    data: filteredMenus,
    columns,
    state: { expanded },
    onExpandedChange: setExpanded,
    getRowId: (row) => String(row.menuId),
    getCoreRowModel: getCoreRowModel(),
    getExpandedRowModel: getExpandedRowModel(),
    getSubRows: (row) => row.children ?? [],
    enableExpanding: true,
    autoResetExpanded: false,
  });

  return (
    <CrudPage
      description="维护系统菜单、路由和权限标识，支持树形层级管理。"
      loading={loading}
      createText="新建菜单"
      createPermission={PERMISSIONS.systemMenuAdd}
      onCreate={() => {
        setCreateSubParent(null);
        dialog.openCreate();
      }}
      onRefresh={onRefresh}
      filters={
        <CrudFilters
          searchFields={[
            {
              key: "menuName",
              placeholder: "搜索菜单名称",
              value: searchName,
              onChange: setSearchName,
            },
          ]}
          onClearFilters={() => setSearchName("")}
        />
      }
    >
      <DataTable
        table={table}
        total={menus.length}
        loading={loading}
        error={error}
        onRetry={onRefresh}
        emptyText="暂无菜单数据"
        hidePagination
        virtualRows
      />

      <MenuFormDialog
        open={dialog.isCreate || dialog.isEdit}
        action={dialog.isCreate ? "create" : dialog.isEdit ? "edit" : null}
        selectedMenu={dialog.selected}
        allMenus={menus}
        createSubParentId={
          createSubParent ? `${createSubParent.menuId}` : undefined
        }
        onClose={() => {
          dialog.close();
          setCreateSubParent(null);
        }}
        onSuccess={() => {
          dialog.close();
          setCreateSubParent(null);
          onRefresh();
        }}
      />

      <DeleteConfirmDialog
        open={dialog.isDelete}
        onClose={dialog.close}
        onConfirm={handleDelete}
        loading={dialog.submitting}
        entityName="菜单"
        itemName={dialog.selected?.menuName}
        description="存在子菜单时无法删除，请先删除子菜单；此操作不可撤销。"
      />
    </CrudPage>
  );
}
