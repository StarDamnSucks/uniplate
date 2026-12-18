/**
 * @file 登录日志表格组件
 *
 * 职责：登录日志的列表展示、搜索、筛选、分页、删除和批量清理。
 */
import { useMemo, useState } from "react";

import { getCoreRowModel, useReactTable } from "@tanstack/react-table";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";

import { getErrorMessage, logError } from "@/lib/api-error";
import { PermissionGate } from "@/components/permission-gate";

import { Button } from "@/components/ui/button";
import { CrudPage } from "@/components/crud/crud-page";
import { PERMISSIONS } from "@/config/permissions";
import { DeleteConfirmDialog } from "@/components/crud/delete-confirm-dialog";
import { DataTable } from "@/components/crud/data-table";
import {
  CrudFilters,
  LOG_STATUS_OPTIONS,
} from "@/components/crud/crud-toolbar";
import { useCrudSearch } from "@/hooks/use-crud-search";
import { useDeleteHandler } from "@/hooks/use-delete-handler";
import { useLogCleanupTask } from "@/hooks/use-log-cleanup-task";
import { usePaginationChange } from "@/hooks/use-pagination-change";
import { LogCleanupDialog } from "@/components/logs/log-cleanup-dialog";
import { LogCleanupStatus } from "@/components/logs/log-cleanup-status";
import { DEFAULT_PAGE_SIZE } from "@/lib/constants";
import {
  batchDeleteLoginLogs,
  getDefaultCleanupDate,
  getLogCleanupMaxDate,
  deleteLoginLog,
  type ListLoginLogParams,
  type LoginLog,
} from "@/services/log";

import { createLoginLogColumns } from "./login-log-columns";

interface LoginLogTableProps {
  logs: LoginLog[];
  total: number;
  loading: boolean;
  error?: string | null;
  onRetry?: () => void;
  params: ListLoginLogParams;
  onParamsChange: React.Dispatch<React.SetStateAction<ListLoginLogParams>>;
  onRefresh: () => void;
}

/**
 * 登录日志表格组件
 *
 * - 列表展示与分页
 * - 搜索（用户名/IP）、筛选（状态）
 * - 单条删除、批量清理
 */
export function LoginLogTable({
  logs,
  total,
  loading,
  error,
  onRetry,
  params,
  onParamsChange,
  onRefresh,
}: LoginLogTableProps) {
  const [deleteTarget, setDeleteTarget] = useState<LoginLog | null>(null);
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [cleanupDate, setCleanupDate] = useState(getDefaultCleanupDate);
  const [submitting, setSubmitting] = useState(false);
  const maxCleanupDate = getLogCleanupMaxDate();

  const {
    pageIndex,
    pageSize,
    totalPages,
    goToPage,
    setPageSize: setLogPageSize,
  } = usePaginationChange(params, onParamsChange, total, DEFAULT_PAGE_SIZE);

  const columns = useMemo(
    () => createLoginLogColumns({ onDelete: setDeleteTarget }),
    [],
  );

  const table = useReactTable({
    data: logs,
    columns,
    pageCount: totalPages,
    manualPagination: true,
    getCoreRowModel: getCoreRowModel(),
    autoResetPageIndex: false,
  });

  const { searchFields, statusFilter, clearFilters, hasFilters } =
    useCrudSearch({
      params,
      onParamsChange,
      fields: [
        { key: "username", placeholder: "搜索用户名" },
        { key: "ipaddr", placeholder: "搜索 IP 地址" },
      ],
      hasStatusFilter: true,
      statusOptions: LOG_STATUS_OPTIONS,
    });

  const handleDelete = useDeleteHandler({
    deleteApi: deleteLoginLog,
    selected: deleteTarget,
    setSubmitting,
    close: () => setDeleteTarget(null),
    onRefresh,
    entityName: "登录日志",
  });

  const {
    task: cleanupTask,
    active: cleanupActive,
    trackTask,
    clearTask,
  } = useLogCleanupTask({ onRefresh });

  const handleBatchCleanup = async () => {
    if (!cleanupDate) return;
    if (cleanupDate > maxCleanupDate) {
      toast.error("清理日期不能晚于 7 天前（日志保留期）");
      return;
    }
    setSubmitting(true);
    try {
      const { taskId } = await batchDeleteLoginLogs(cleanupDate);
      toast.info("登录日志清理任务已提交，正在后台执行");
      setCleanupOpen(false);
      trackTask(taskId);
    } catch (error) {
      logError("批量清理登录日志失败", error);
      toast.error(getErrorMessage(error, "批量清理登录日志失败"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <CrudPage
      description="查看系统登录记录，支持按用户名、IP 地址和状态筛选。"
      loading={loading}
      showCreate={false}
      extraActions={
        <PermissionGate permission={PERMISSIONS.monitorLogininforRemove}>
          <Button
            variant="destructive"
            size="sm"
            onClick={() => setCleanupOpen(true)}
            disabled={loading || cleanupActive}
          >
            <Trash2 />
            批量清理
          </Button>
        </PermissionGate>
      }
      onRefresh={onRefresh}
      filters={
        <CrudFilters
          searchFields={searchFields}
          statusFilter={statusFilter}
          onClearFilters={clearFilters}
        />
      }
    >
      <LogCleanupStatus
        task={cleanupTask}
        active={cleanupActive}
        onDismiss={clearTask}
      />

      <DataTable
        table={table}
        total={total}
        loading={loading}
        error={error}
        onRetry={onRetry}
        emptyText={
          hasFilters ? "未找到匹配日志，试试清空筛选" : "暂无登录日志数据"
        }
        loadingText="正在加载登录日志数据..."
        pageIndex={pageIndex}
        pageSize={pageSize}
        totalPages={totalPages}
        onPageChange={goToPage}
        onPageSizeChange={setLogPageSize}
      />

      <DeleteConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void handleDelete()}
        loading={submitting}
        title="删除登录日志"
        confirmText="删除"
        description={
          <>
            确认删除用户名为{" "}
            <span className="font-medium text-foreground">
              {deleteTarget?.username}
            </span>{" "}
            的登录日志？此操作不可撤销。
          </>
        }
      />

      <LogCleanupDialog
        open={cleanupOpen}
        onOpenChange={setCleanupOpen}
        title="批量清理登录日志"
        description="清理所选日期之前的登录日志，建议先确认登录审计留存要求。"
        inputId="login-cleanup-date"
        date={cleanupDate}
        onDateChange={setCleanupDate}
        maxDate={maxCleanupDate}
        submitting={submitting}
        onConfirm={() => void handleBatchCleanup()}
      />
    </CrudPage>
  );
}
