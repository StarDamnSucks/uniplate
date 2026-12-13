import { DEFAULT_PAGE_SIZE } from "@/lib/constants";
import { getUsers, type ListUserParams, type SysUser } from "@/services/user";
import { usePaginatedList } from "@/hooks/use-paginated-list";

import { UsersTable } from "./_components/users-table";

export default function Page() {
  const {
    data: users,
    total,
    loading,
    error,
    params,
    setParams,
    refresh,
  } = usePaginatedList<SysUser, ListUserParams>({
    fetcher: getUsers,
    defaultParams: { pageNum: 1, pageSize: DEFAULT_PAGE_SIZE },
    errorMessage: "获取用户列表失败",
  });

  return (
    <UsersTable
      users={users}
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
