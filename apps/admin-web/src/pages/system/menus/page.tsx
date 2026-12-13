import { getAllMenus, type SysMenu } from "@/services/menu";
import { useList } from "@/hooks/use-list";

import { MenuTable } from "./_components/menu-table";

export default function Page() {
  const {
    data: menus,
    loading,
    error,
    refresh,
  } = useList<SysMenu>({
    fetcher: (signal) => getAllMenus(signal),
    errorMessage: "获取菜单树失败",
  });

  return (
    <MenuTable
      menus={menus}
      loading={loading}
      error={error}
      onRefresh={refresh}
    />
  );
}
