/**
 * @file 操作日志表格组件
 *
 * 职责：操作日志的列表展示、搜索、筛选、分页、详情查看、删除和批量清理。
 */
import { useEffect, useMemo, useState } from "react";

import { getCoreRowModel, useReactTable } from "@tanstack/react-table";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";

import { getErrorMessage, logError } from "@/lib/api-error";
import { PermissionGate } from "@/components/permission-gate";

import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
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
import { DEFAULT_PAGE_SIZE } from "@/lib/constants";
import {
  batchDeleteOperationLogs,
  getDefaultCleanupDate,
  getLogCleanupMaxDate,
  deleteOperationLog,
  getOperationLogDetail,
  type ListOperationLogParams,
  type OperationLog,
} from "@/services/log";
import { BUSINESS_TYPE_META } from "@/lib/meta";

import { LogCleanupDialog } from "@/components/logs/log-cleanup-dialog";
import { LogCleanupStatus } from "@/components/logs/log-cleanup-status";

import { OperationLogDetailDialog } from "./operation-log-detail-dialog";
import { createOperationLogColumns } from "./operation-log-columns";

interface OperationLogTableProps {
  logs: OperationLog[];
  total: number;
  loading: boolean;
  error?: string | null;
  onRetry?: () => void;
  params: ListOperationLogParams;
  onParamsChange: React.Dispatch<React.SetStateAction<ListOperationLogParams>>;
  onRefresh: () => void;
}

/**
 * 操作日志表格组件
 *
 * - 列表展示与分页
 * - 搜索（标题/操作人）、筛选（业务类型/状态）
 * - 详情查看、单条删除、批量清理
 */
export function OperationLogTable({
  logs,
  total,
  loading,
  error,
  onRetry,
  params,
  onParamsChange,
  onRefresh,
}: OperationLogTableProps) {
  const [detailTarget, setDetailTarget] = useState<OperationLog | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<OperationLog | null>(null);
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [cleanupDate, setCleanupDate] = useState(getDefaultCleanupDate);
  const [submitting, setSubmitting] = useState(false);
  const maxCleanupDate = getLogCleanupMaxDate();

  const detailId = detailTarget?.id;
  // 详情失败后允许重试：仅改变该值即可重跑同一请求
  const [detailReloadKey, setDetailReloadKey] = useState(0);

  useEffect(() => {
    if (!detailId) return;

    const controller = new AbortController();
    setDetailLoading(true);
    setDetailError(null);

    void getOperationLogDetail(detailId, controller.signal)
      .then((detail) => {
        if (!controller.signal.aborted) {
          setDetailTarget(detail);
          setDetailError(null);
        }
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        logError("获取操作日志详情失败", error);
        const message = getErrorMessage(error, "获取操作日志详情失败");
        setDetailError(message);
        toast.error(message);
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setDetailLoading(false);
        }
      });

    return () => controller.abort();
  }, [detailId, detailReloadKey]);

  const {
    pageIndex,
    pageSize,
    totalPages,
    goToPage,
    setPageSize: setOpLogPageSize,
  } = usePaginationChange(params, onParamsChange, total, DEFAULT_PAGE_SIZE);

  const columns = useMemo(
    () =>
      createOperationLogColumns({
        onViewDetail: setDetailTarget,
        onDelete: setDeleteTarget,
      }),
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
        { key: "title", placeholder: "搜索标题" },
        { key: "operName", placeholder: "搜索操作人" },
      ],
      hasStatusFilter: true,
      statusOptions: LOG_STATUS_OPTIONS,
      clearKeys: ["businessType"],
    });

  const handleDelete = useDeleteHandler({
    deleteApi: deleteOperationLog,
    selected: deleteTarget,
    setSubmitting,
    close: () => setDeleteTarget(null),
    onRefresh,
    entityName: "操作日志",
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
      const { taskId } = await batchDeleteOperationLogs(cleanupDate);
      toast.info("操作日志清理任务已提交，正在后台执行");
      setCleanupOpen(false);
      trackTask(taskId);
    } catch (error) {
      logError("批量清理操作日志失败", error);
      toast.error(getErrorMessage(error, "批量清理操作日志失败"));
    } finally {
      setSubmitting(false);
    }
  };

  const closeDetail = () => {
    setDetailTarget(null);
    setDetailLoading(false);
    setDetailError(null);
  };

  const retryDetail = () => setDetailReloadKey((key) => key + 1);

  return (
    <CrudPage
      description="查看系统操作记录，支持按标题、操作人、业务类型和状态筛选。"
      loading={loading}
      showCreate={false}
      extraActions={
        <PermissionGate permission={PERMISSIONS.monitorOperlogRemove}>
          <Button
            variant="outline"
            size="sm"
            className="text-destructive hover:text-destructive"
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
          extraFilters={
            <Select
              value={params.businessType?.toString() ?? "All"}
              onValueChange={(value) =>
                onParamsChange((old) => {
                  const next: ListOperationLogParams = { ...old, pageNum: 1 };
                  if (value === "All") {
                    delete next.businessType;
                  } else {
                    next.businessType = Number(value);
                  }
                  return next;
                })
              }
            >
              <SelectTrigger
                size="sm"
                className="w-40"
                aria-label="业务类型筛选"
              >
                <span className="text-muted-foreground">业务:</span>
                <SelectValue placeholder="业务类型" />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="All">全部业务</SelectItem>
                  {/* 选项由 BUSINESS_TYPE_META 生成，避免与后端枚举漂移
                      （曾漏掉 4 授权 / 5 导出 / 6 导入） */}
                  {Object.entries(BUSINESS_TYPE_META).map(([value, meta]) => (
                    <SelectItem key={value} value={value}>
                      {meta.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          }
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
          hasFilters ? "未找到匹配日志，试试清空筛选" : "暂无操作日志数据"
        }
        loadingText="正在加载操作日志数据..."
        pageIndex={pageIndex}
        pageSize={pageSize}
        totalPages={totalPages}
        onPageChange={goToPage}
        onPageSizeChange={setOpLogPageSize}
      />

      <OperationLogDetailDialog
        target={detailTarget}
        loading={detailLoading}
        error={detailError}
        onRetry={retryDetail}
        onClose={closeDetail}
      />

      <DeleteConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void handleDelete()}
        loading={submitting}
        title="删除操作日志"
        confirmText="删除"
        description={
          <>
            确认删除标题为{" "}
            <span className="font-medium text-foreground">
              {deleteTarget?.title}
            </span>{" "}
            的操作日志？此操作不可撤销。
          </>
        }
      />

      <LogCleanupDialog
        open={cleanupOpen}
        onOpenChange={setCleanupOpen}
        title="批量清理操作日志"
        description="清理所选日期之前的操作日志，建议先确认数据归档策略。"
        inputId="operation-cleanup-date"
        date={cleanupDate}
        onDateChange={setCleanupDate}
        maxDate={maxCleanupDate}
        submitting={submitting}
        onConfirm={() => void handleBatchCleanup()}
      />
    </CrudPage>
  );
}
