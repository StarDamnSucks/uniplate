import { useEffect } from "react";
import { useLocation } from "react-router-dom";

import { useRouteMeta } from "@/hooks/use-route-meta";
import { normalizeRoutePath } from "@/navigation/route-meta";

/** 根据当前路由与动态菜单同步 document.title */
export function RouteTitle() {
  const { pathname } = useLocation();
  const routeMeta = useRouteMeta();

  useEffect(() => {
    document.title = `${routeMeta[normalizeRoutePath(pathname)]?.title ?? "管理系统"} · Uniplate`;
  }, [pathname, routeMeta]);

  return null;
}
