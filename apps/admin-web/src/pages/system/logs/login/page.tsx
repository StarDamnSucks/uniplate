import { DEFAULT_PAGE_SIZE } from "@/lib/constants";
import {
  getLoginLogs,
  type ListLoginLogParams,
  type LoginLog,
} from "@/services/log";
import { usePaginatedList } from "@/hooks/use-paginated-list";

import { LoginLogTable } from "./_components/login-log-table";

export default function Page() {
  const {
    data: logs,
    total,
    loading,
    error,
    params,
    setParams,
    refresh,
  } = usePaginatedList<LoginLog, ListLoginLogParams>({
    fetcher: getLoginLogs,
    defaultParams: { pageNum: 1, pageSize: DEFAULT_PAGE_SIZE },
    errorMessage: "获取登录日志失败",
  });

  return (
    <LoginLogTable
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
