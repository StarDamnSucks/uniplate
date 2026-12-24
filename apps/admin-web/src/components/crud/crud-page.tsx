/**
 * @file CRUD 页面骨架
 *
 * 统一各管理页面的卡片结构：
 * Card → 页头（标题/描述/动作）→ 筛选区 → 内容（表格、对话框）。
 * 标题由当前路由的 `useRouteMeta` 提供，避免表格再写一份中文标题；
 * 因此本组件必须渲染在 React Router 的上下文内。
 * 对话框通过 Portal 渲染，放在 children 中不会影响布局。
 */
import { type ReactNode } from "react";
import { useLocation } from "react-router-dom";

import { Card, CardContent, CardHeader } from "@/components/ui/card";
import {
  CrudHeader,
  type CrudHeaderProps,
} from "@/components/crud/crud-toolbar";
import { useRouteMeta } from "@/hooks/use-route-meta";
import { normalizeRoutePath } from "@/navigation/route-meta";

/** 统一的页头样式：有动作区时在移动端单列、桌面端两列 */
const CRUD_CARD_HEADER_CLASS =
  "border-b border-border has-data-[slot=card-action]:grid-cols-1 md:has-data-[slot=card-action]:grid-cols-[1fr_auto]";

interface CrudPageProps extends Omit<CrudHeaderProps, "title"> {
  /** 筛选区（CrudFilters），为空时不渲染 */
  filters?: ReactNode;
  /** 表格与对话框 */
  children: ReactNode;
}

/**
 * CRUD 页面骨架
 *
 * @example
 * ```tsx
 * <CrudPage description="…" onCreate={openCreate}>
 *   <CrudFilters … />
 *   <DataTable … />
 * </CrudPage>
 * ```
 */
export function CrudPage({ filters, children, ...headerProps }: CrudPageProps) {
  const { pathname } = useLocation();
  const routeMeta = useRouteMeta();
  const title = routeMeta[normalizeRoutePath(pathname)]?.title ?? "管理系统";

  return (
    <Card className="shadow-xs">
      <CardHeader className={CRUD_CARD_HEADER_CLASS}>
        <CrudHeader {...headerProps} title={title} />
      </CardHeader>
      <CardContent className="flex flex-col gap-4 p-0">
        {filters && <div className="px-4">{filters}</div>}
        {children}
      </CardContent>
    </Card>
  );
}
