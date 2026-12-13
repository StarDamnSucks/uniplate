import { getDeptList, type SysDept } from "@/services/dept";
import { useList } from "@/hooks/use-list";

import { DeptTable } from "./_components/dept-table";

export default function Page() {
  const {
    data: depts,
    loading,
    error,
    refresh,
  } = useList<SysDept>({
    fetcher: getDeptList,
    errorMessage: "获取部门树失败",
  });

  return (
    <DeptTable
      depts={depts}
      loading={loading}
      error={error}
      onRefresh={refresh}
    />
  );
}
