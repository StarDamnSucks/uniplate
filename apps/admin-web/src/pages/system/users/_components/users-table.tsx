/**
 * @file 用户管理主组件
 *
 * 职责：用户列表展示、搜索、分页、CRUD 操作编排。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import {
  getCoreRowModel,
  useReactTable,
  type Table,
} from "@tanstack/react-table";

import { PermissionGate } from "@/components/permission-gate";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { CrudPage } from "@/components/crud/crud-page";
import { PERMISSIONS } from "@/config/permissions";
import { DataTable } from "@/components/crud/data-table";
import { CrudFilters } from "@/components/crud/crud-toolbar";
import { DeleteConfirmDialog } from "@/components/crud/delete-confirm-dialog";
import { useCrudDialog } from "@/hooks/use-crud-dialog";
import { useCrudSearch } from "@/hooks/use-crud-search";
import { useDeleteHandler } from "@/hooks/use-delete-handler";
import { usePaginationChange } from "@/hooks/use-pagination-change";
import { DEFAULT_PAGE_SIZE } from "@/lib/constants";
import { revealSensitiveFields } from "@/services/sensitive";
import { deleteUser, type ListUserParams, type SysUser } from "@/services/user";
import { useAuthStore } from "@/stores/auth/auth-provider";

import { useUserBatchActions } from "./use-user-batch-actions";
import { type UserAction, createUsersColumns } from "./users-columns";
import { UsersFormDialog } from "./users-form-dialog";

interface UsersTableProps {
  users: SysUser[];
  total: number;
  loading: boolean;
  error?: string | null;
  onRetry?: () => void;
  params: ListUserParams;
  onParamsChange: React.Dispatch<React.SetStateAction<ListUserParams>>;
  onRefresh: () => void;
}

/**
 * 用户管理主组件
 *
 * - 列表展示与分页
 * - 搜索（用户名/昵称）和状态筛选
 * - 新建/编辑/删除 CRUD 操作
 */
export function UsersTable({
  users,
  total,
  loading,
  error,
  onRetry,
  params,
  onParamsChange,
  onRefresh,
}: UsersTableProps) {
  const dialog = useCrudDialog<SysUser>();
  const currentUserId = useAuthStore((s) => s.user?.id);
  const currentUserIsAdmin = useAuthStore((s) => s.user?.isAdmin === true);
  const [rowSelection, setRowSelection] = useState({});
  const tableRef = useRef<Table<SysUser> | null>(null);

  const getSelectedIds = useCallback(
    () =>
      tableRef.current
        ?.getSelectedRowModel()
        .rows.map((row) => row.original.id) ?? [],
    [],
  );
  const resetSelection = useCallback(() => {
    tableRef.current?.resetRowSelection();
  }, []);

  const {
    togglingUserId,
    batchSubmitting,
    batchDeleteOpen,
    setBatchDeleteOpen,
    statusConfirm,
    setStatusConfirm,
    handleToggleStatus,
    handleBatchStatus,
    confirmStatusChange,
    handleBatchDelete,
  } = useUserBatchActions({ users, getSelectedIds, resetSelection, onRefresh });

  const {
    pageIndex,
    pageSize,
    totalPages,
    goToPage,
    setPageSize: setUserPageSize,
  } = usePaginationChange(params, onParamsChange, total, DEFAULT_PAGE_SIZE);

  const { searchFields, statusFilter, clearFilters } = useCrudSearch({
    params,
    onParamsChange,
    fields: [{ key: "keyword", placeholder: "搜索用户名/昵称..." }],
    hasStatusFilter: true,
  });

  // 删除
  const handleDelete = useDeleteHandler({
    deleteApi: deleteUser,
    selected: dialog.selected,
    setSubmitting: dialog.setSubmitting,
    close: dialog.close,
    onRefresh,
    entityName: "用户",
  });

  // 操作列回调
  const handleAction = useCallback(
    (actionType: UserAction, user: SysUser) => {
      if (actionType === "edit") {
        // 列表只下发掩码值；编辑表单必须拿到完整值，否则保存会把掩码写回数据库
        void (async () => {
          try {
            const fields = await revealSensitiveFields("user-list", user.id);
            dialog.openEdit({
              ...user,
              email: fields["email"] ?? "",
              phoneNumber: fields["phoneNumber"] ?? "",
            });
          } catch {
            toast.error("无法获取用户完整信息，请稍后重试");
          }
        })();
      } else if (actionType === "delete") {
        dialog.openDelete(user);
      }
    },
    [dialog],
  );

  const columns = useMemo(
    () =>
      createUsersColumns(
        handleAction,
        {
          edit: PERMISSIONS.systemUserEdit,
          delete: PERMISSIONS.systemUserRemove,
        },
        {
          currentUserId,
          currentUserIsAdmin,
          togglingUserId,
          onToggleStatus: handleToggleStatus,
        },
      ),
    [
      handleAction,
      currentUserId,
      currentUserIsAdmin,
      togglingUserId,
      handleToggleStatus,
    ],
  );

  const table = useReactTable({
    data: users,
    columns,
    state: { rowSelection },
    getRowId: (row) => String(row.id),
    autoResetPageIndex: false,
    manualPagination: true,
    pageCount: totalPages,
    // 当前登录用户与超级管理员不允许批量删除/停用，直接禁用其选择框
    enableRowSelection: (row) =>
      row.original.id !== currentUserId && !row.original.isAdmin,
    onRowSelectionChange: setRowSelection,
    getCoreRowModel: getCoreRowModel(),
  });

  useEffect(() => {
    tableRef.current = table;
  }, [table]);

  // 批量操作只作用于当前页；翻页/搜索/筛选后清空选择，避免"看似跨页选中"
  useEffect(() => {
    setRowSelection({});
  }, [params.pageNum, params.pageSize, params.keyword, params.status]);

  const selectedCount = table.getSelectedRowModel().rows.length;

  const hasFilters = Boolean(params.keyword || params.status !== undefined);

  return (
    <CrudPage
      description="管理系统用户账号、状态和基本信息。"
      loading={loading}
      createText="新建用户"
      createPermission={PERMISSIONS.systemUserAdd}
      onCreate={dialog.openCreate}
      onRefresh={onRefresh}
      extraActions={
        selectedCount > 0 ? (
          <div className="flex items-center gap-2">
            <PermissionGate permission={PERMISSIONS.systemUserEdit}>
              <Button
                size="sm"
                variant="outline"
                disabled={batchSubmitting}
                onClick={() => handleBatchStatus(1)}
              >
                批量启用
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={batchSubmitting}
                onClick={() => handleBatchStatus(0)}
              >
                批量停用
              </Button>
            </PermissionGate>
            <PermissionGate permission={PERMISSIONS.systemUserRemove}>
              <Button
                size="sm"
                variant="destructive"
                disabled={batchSubmitting}
                onClick={() => setBatchDeleteOpen(true)}
              >
                批量删除
              </Button>
            </PermissionGate>
          </div>
        ) : undefined
      }
      filters={
        <CrudFilters
          searchFields={searchFields}
          statusFilter={statusFilter}
          onClearFilters={clearFilters}
          selectedCount={selectedCount}
        />
      }
    >
      <DataTable
        table={table}
        total={total}
        loading={loading}
        error={error}
        onRetry={onRetry}
        emptyText={hasFilters ? "未找到匹配用户，试试清空筛选" : "暂无用户数据"}
        className="min-w-[62rem]"
        pageIndex={pageIndex}
        pageSize={pageSize}
        totalPages={totalPages}
        onPageChange={goToPage}
        onPageSizeChange={setUserPageSize}
      />

      {/* 创建/编辑对话框 */}
      <UsersFormDialog
        open={dialog.isCreate || dialog.isEdit}
        action={dialog.isCreate ? "create" : dialog.isEdit ? "edit" : null}
        selectedUser={dialog.selected}
        onClose={dialog.close}
        onSuccess={() => {
          dialog.close();
          onRefresh();
        }}
      />

      {/* 停用确认对话框 */}
      <AlertDialog
        open={statusConfirm !== null}
        onOpenChange={(open) => !open && setStatusConfirm(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{statusConfirm?.title}</AlertDialogTitle>
            <AlertDialogDescription>
              {statusConfirm?.description}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={batchSubmitting}>
              取消
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => {
                event.preventDefault();
                void confirmStatusChange();
              }}
              disabled={batchSubmitting}
            >
              确认停用
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 批量删除确认对话框 */}
      <DeleteConfirmDialog
        open={batchDeleteOpen}
        onClose={() => setBatchDeleteOpen(false)}
        onConfirm={handleBatchDelete}
        loading={batchSubmitting}
        title="批量删除用户"
        description={`确认删除已选中的 ${selectedCount} 个用户？此操作不可撤销。`}
        confirmText="确认删除"
      />

      {/* 删除确认对话框 */}
      <DeleteConfirmDialog
        open={dialog.isDelete}
        onClose={dialog.close}
        onConfirm={handleDelete}
        loading={dialog.submitting}
        entityName="用户"
        itemName={dialog.selected?.nickname}
        itemIdentifier={dialog.selected?.username}
      />
    </CrudPage>
  );
}
