/**
 * @file 角色管理主组件
 *
 * 职责：角色列表展示、搜索、分页、CRUD 操作编排、菜单权限分配。
 */
import { useCallback, useMemo, useState } from "react";

import { getCoreRowModel, useReactTable } from "@tanstack/react-table";

import { CrudPage } from "@/components/crud/crud-page";
import { PERMISSIONS } from "@/config/permissions";
import { DataTable } from "@/components/crud/data-table";
import { CrudFilters } from "@/components/crud/crud-toolbar";
import { DeleteConfirmDialog } from "@/components/crud/delete-confirm-dialog";
import { useCrudDialog } from "@/hooks/use-crud-dialog";
import { useCrudSearch } from "@/hooks/use-crud-search";
import { useDeleteHandler } from "@/hooks/use-delete-handler";
import { usePaginationChange } from "@/hooks/use-pagination-change";
import { useSessionRefresh } from "@/hooks/use-session-refresh";
import { DEFAULT_PAGE_SIZE } from "@/lib/constants";
import { deleteRole, type ListRoleParams, type SysRole } from "@/services/role";
import { useAuthStore } from "@/stores/auth/auth-provider";

import { type RoleAction, createRolesColumns } from "./roles-columns";
import { RolesFormDialog } from "./roles-form-dialog";
import { RolesMenuDialog } from "./roles-menu-dialog";

interface RolesTableProps {
  roles: SysRole[];
  total: number;
  loading: boolean;
  error?: string | null;
  onRetry?: () => void;
  params: ListRoleParams;
  onParamsChange: React.Dispatch<React.SetStateAction<ListRoleParams>>;
  onRefresh: () => void;
}

/**
 * 角色管理主组件
 *
 * - 列表展示与分页
 * - 搜索（角色名称/权限标识）和状态筛选
 * - 新建/编辑/删除 CRUD 操作
 * - 菜单权限分配
 */
export function RolesTable({
  roles,
  total,
  loading,
  error,
  onRetry,
  params,
  onParamsChange,
  onRefresh,
}: RolesTableProps) {
  const dialog = useCrudDialog<SysRole>();
  const [menuRole, setMenuRole] = useState<SysRole | null>(null);
  const refreshSession = useSessionRefresh();
  const currentRoles = useAuthStore((s) => s.user?.roles);
  const isAdmin = useAuthStore((s) => s.user?.isAdmin === true);

  const {
    pageIndex,
    pageSize,
    totalPages,
    goToPage,
    setPageSize: setRolePageSize,
  } = usePaginationChange(params, onParamsChange, total, DEFAULT_PAGE_SIZE);

  const { searchFields, statusFilter, clearFilters, hasFilters } =
    useCrudSearch({
      params,
      onParamsChange,
      fields: [
        { key: "roleName", placeholder: "搜索角色名称" },
        { key: "roleKey", placeholder: "搜索权限标识" },
      ],
      hasStatusFilter: true,
    });

  // 删除：删掉自己所属角色后侧栏仍会显示已无权入口，点进去才 403，
  // 因此与授权路径一致地刷新侧栏菜单与当前用户权限。
  const handleDelete = useDeleteHandler({
    deleteApi: deleteRole,
    selected: dialog.selected,
    setSubmitting: dialog.setSubmitting,
    close: dialog.close,
    onRefresh,
    entityName: "角色",
    onSuccess: () => refreshSession(),
  });

  // 操作列回调
  const handleAction = useCallback(
    (actionType: RoleAction, role: SysRole) => {
      if (actionType === "edit") dialog.openEdit(role);
      else if (actionType === "delete") dialog.openDelete(role);
      else if (actionType === "assign-menu") {
        setMenuRole(role);
      }
    },
    [dialog],
  );

  /** 菜单授权成功后刷新侧栏；若改的是当前用户所属角色，同时刷新权限集合 */
  const handleMenuAssignSuccess = useCallback(() => {
    const assignedRole = menuRole;
    setMenuRole(null);
    refreshSession({
      // 非当前用户所属角色时无需重拉 /auth/me，但仍要重建侧栏
      refreshUser: Boolean(
        assignedRole && currentRoles?.includes(assignedRole.roleKey),
      ),
    });
  }, [currentRoles, menuRole, refreshSession]);

  const columns = useMemo(
    () =>
      createRolesColumns(
        handleAction,
        {
          edit: PERMISSIONS.systemRoleEdit,
          assign: PERMISSIONS.systemRoleGrant,
          delete: PERMISSIONS.systemRoleRemove,
        },
        { isAdmin, currentRoleKeys: currentRoles },
      ),
    [handleAction, isAdmin, currentRoles],
  );

  const table = useReactTable({
    data: roles,
    columns,
    defaultColumn: { size: 140, minSize: 80, maxSize: 420 },
    manualPagination: true,
    pageCount: totalPages,
    getCoreRowModel: getCoreRowModel(),
    autoResetPageIndex: false,
  });

  return (
    <CrudPage
      description="维护系统角色和权限，支持按角色名称、权限标识和状态筛选。"
      loading={loading}
      createText="新建角色"
      createPermission={PERMISSIONS.systemRoleAdd}
      onCreate={dialog.openCreate}
      onRefresh={onRefresh}
      filters={
        <CrudFilters
          searchFields={searchFields}
          statusFilter={statusFilter}
          onClearFilters={clearFilters}
        />
      }
    >
      <DataTable
        table={table}
        total={total}
        loading={loading}
        error={error}
        onRetry={onRetry}
        emptyText={hasFilters ? "未找到匹配角色，试试清空筛选" : "暂无角色数据"}
        pageIndex={pageIndex}
        pageSize={pageSize}
        totalPages={totalPages}
        onPageChange={goToPage}
        onPageSizeChange={setRolePageSize}
      />

      {/* 创建/编辑对话框 */}
      <RolesFormDialog
        open={dialog.isCreate || dialog.isEdit}
        action={dialog.isCreate ? "create" : dialog.isEdit ? "edit" : null}
        selectedRole={dialog.selected}
        onClose={dialog.close}
        onSuccess={() => {
          dialog.close();
          onRefresh();
        }}
      />

      {/* 菜单权限分配对话框 */}
      <RolesMenuDialog
        open={menuRole !== null}
        selectedRole={menuRole}
        onClose={() => setMenuRole(null)}
        onSuccess={handleMenuAssignSuccess}
      />

      {/* 删除确认对话框 */}
      <DeleteConfirmDialog
        open={dialog.isDelete}
        onClose={dialog.close}
        onConfirm={handleDelete}
        loading={dialog.submitting}
        entityName="角色"
        itemName={dialog.selected?.roleName}
      />
    </CrudPage>
  );
}
