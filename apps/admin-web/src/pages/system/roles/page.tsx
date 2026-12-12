import { DEFAULT_PAGE_SIZE } from "@/lib/constants";
import { getRoles, type ListRoleParams, type SysRole } from "@/services/role";
import { usePaginatedList } from "@/hooks/use-paginated-list";

import { RolesTable } from "./_components/roles-table";

export default function Page() {
  const {
    data: roles,
    total,
    loading,
    error,
    params,
    setParams,
    refresh,
  } = usePaginatedList<SysRole, ListRoleParams>({
    fetcher: getRoles,
    defaultParams: { pageNum: 1, pageSize: DEFAULT_PAGE_SIZE },
    errorMessage: "获取角色列表失败",
  });

  return (
    <RolesTable
      roles={roles}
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
