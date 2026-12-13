import { Fragment } from "react";

import { Link, useLocation } from "react-router-dom";

import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { useRouteMeta } from "@/hooks/use-route-meta";
import { normalizeRoutePath } from "@/navigation/route-meta";

export function PageBreadcrumb() {
  const { pathname } = useLocation();
  const routeMeta = useRouteMeta();
  const meta = routeMeta[normalizeRoutePath(pathname)];

  const parents = meta?.parents ?? [];
  if (!meta || parents.length === 0) return null;

  return (
    <div className="mb-4">
      <Breadcrumb>
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink asChild>
              <Link to="/dashboard/default">首页</Link>
            </BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          {parents.map((parent) => (
            <Fragment key={parent}>
              <BreadcrumbItem>
                <span>{parent}</span>
              </BreadcrumbItem>
              <BreadcrumbSeparator />
            </Fragment>
          ))}
          <BreadcrumbItem>
            <BreadcrumbPage>{meta.title}</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
    </div>
  );
}
