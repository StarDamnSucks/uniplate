import { DEFAULT_PAGE_SIZE } from "@/lib/constants";
import {
  getOperationLogs,
  type ListOperationLogParams,
  type OperationLog,
} from "@/services/log";
import { usePaginatedList } from "@/hooks/use-paginated-list";

import { OperationLogTable } from "./_components/operation-log-table";

export default function Page() {
  const {
    data: logs,
    total,
    loading,
    error,
    params,
    setParams,
    refresh,
  } = usePaginatedList<OperationLog, ListOperationLogParams>({
    fetcher: getOperationLogs,
    defaultParams: { pageNum: 1, pageSize: DEFAULT_PAGE_SIZE },
    errorMessage: "获取操作日志失败",
  });

  return (
    <OperationLogTable
      logs={logs}
      total={total}
      loading={loading}
      error={error}
      onRetry={refresh}
      params={params}
      onParamsChange={setParams}
      onRefresh={refresh}
    />
  );
}
