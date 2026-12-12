import { useMemo } from "react";

import { mergeRouteMeta } from "@/navigation/route-meta";

import { useMenusOptional } from "./use-menus";

/**
 * 合并静态兜底与后端菜单生成的路由元数据。
 *
 * 后端菜单命名优先；没有 MenusProvider（组件单测、错误边界等）时
 * 退回静态 `ROUTE_META`，避免标题类组件强制依赖菜单上下文。
 */
export function useRouteMeta() {
  const menus = useMenusOptional();

  return useMemo(() => mergeRouteMeta(menus?.groups ?? []), [menus?.groups]);
}
