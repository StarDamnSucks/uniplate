/**
 * @file 功能开关管理主组件
 *
 * 职责：功能开关列表展示、搜索、分页、CRUD 操作编排。
 */
import { useCallback, useMemo } from "react";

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
import { DEFAULT_PAGE_SIZE } from "@/lib/constants";
import {
  deleteFeatureFlag,
  type ListFeatureFlagParams,
  type SysFeatureFlag,
} from "@/services/feature-flag";

import {
  type FeatureFlagAction,
  createFeatureFlagsColumns,
} from "./feature-flags-columns";
import { FeatureFlagFormDialog } from "./feature-flag-form-dialog";

interface FeatureFlagsTableProps {
  flags: SysFeatureFlag[];
  total: number;
  loading: boolean;
  error?: string | null;
  onRetry?: () => void;
  params: ListFeatureFlagParams;
  onParamsChange: React.Dispatch<React.SetStateAction<ListFeatureFlagParams>>;
  onRefresh: () => void;
}

/** 功能开关管理主组件 */
export function FeatureFlagsTable({
  flags,
  total,
  loading,
  error,
  onRetry,
  params,
  onParamsChange,
  onRefresh,
}: FeatureFlagsTableProps) {
  const dialog = useCrudDialog<SysFeatureFlag>();

  const {
    pageIndex,
    pageSize,
    totalPages,
    goToPage,
    setPageSize: setFlagPageSize,
  } = usePaginationChange(params, onParamsChange, total, DEFAULT_PAGE_SIZE);

  const { searchFields, clearFilters, hasFilters } = useCrudSearch({
    params,
    onParamsChange,
    fields: [{ key: "flagKey", placeholder: "搜索开关标识" }],
  });

  const handleDelete = useDeleteHandler({
    deleteApi: deleteFeatureFlag,
    selected: dialog.selected,
    setSubmitting: dialog.setSubmitting,
    close: dialog.close,
    onRefresh,
    entityName: "功能开关",
  });

  const handleAction = useCallback(
    (action: FeatureFlagAction, flag: SysFeatureFlag) => {
      if (action === "edit") dialog.openEdit(flag);
      else dialog.openDelete(flag);
    },
    [dialog],
  );

  const columns = useMemo(
    () =>
      createFeatureFlagsColumns(handleAction, {
        edit: PERMISSIONS.systemFlagEdit,
        delete: PERMISSIONS.systemFlagRemove,
      }),
    [handleAction],
  );

  const table = useReactTable({
    data: flags,
    columns,
    defaultColumn: { size: 140, minSize: 80, maxSize: 420 },
    manualPagination: true,
    pageCount: totalPages,
    getCoreRowModel: getCoreRowModel(),
    autoResetPageIndex: false,
  });

  return (
    <CrudPage
      description="运行时功能开关默认关闭；支持用户/角色白名单与百分比灰度，可按用户即时生效。"
      loading={loading}
      createText="新建功能开关"
      createPermission={PERMISSIONS.systemFlagAdd}
      onCreate={dialog.openCreate}
      onRefresh={onRefresh}
      filters={
        <CrudFilters
          searchFields={searchFields}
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
        emptyText={
          hasFilters ? "未找到匹配功能开关，试试清空筛选" : "暂无功能开关"
        }
        pageIndex={pageIndex}
        pageSize={pageSize}
        totalPages={totalPages}
        onPageChange={goToPage}
        onPageSizeChange={setFlagPageSize}
      />

      <FeatureFlagFormDialog
        open={dialog.isCreate || dialog.isEdit}
        action={dialog.isCreate ? "create" : dialog.isEdit ? "edit" : null}
        selectedFlag={dialog.selected}
        onClose={dialog.close}
        onSuccess={() => {
          dialog.close();
          onRefresh();
        }}
      />

      <DeleteConfirmDialog
        open={dialog.isDelete}
        onClose={dialog.close}
        onConfirm={handleDelete}
        loading={dialog.submitting}
        entityName="功能开关"
        itemName={dialog.selected?.flagKey}
      />
    </CrudPage>
  );
}
