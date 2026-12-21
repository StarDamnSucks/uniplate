import { DEFAULT_PAGE_SIZE } from "@/lib/constants";
import {
  getFeatureFlags,
  type ListFeatureFlagParams,
  type SysFeatureFlag,
} from "@/services/feature-flag";
import { usePaginatedList } from "@/hooks/use-paginated-list";

import { FeatureFlagsTable } from "./_components/feature-flags-table";

export default function Page() {
  const {
    data: flags,
    total,
    loading,
    error,
    params,
    setParams,
    refresh,
  } = usePaginatedList<SysFeatureFlag, ListFeatureFlagParams>({
    fetcher: getFeatureFlags,
    defaultParams: { pageNum: 1, pageSize: DEFAULT_PAGE_SIZE },
    errorMessage: "获取功能开关列表失败",
  });

  return (
    <FeatureFlagsTable
      flags={flags}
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
