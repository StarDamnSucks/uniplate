import { Link } from "react-router-dom";
import { ArrowRight, FileClock, LogIn } from "lucide-react";

import { MetaBadge } from "@/components/crud/status-badge";
import { PERMISSIONS } from "@/config/permissions";
import { usePaginatedList } from "@/hooks/use-paginated-list";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { hasPermission } from "@/lib/permissions";
import { formatDateTime } from "@/lib/utils";
import {
  BUSINESS_TYPE_META,
  LOGIN_STATUS_META,
  getStatusMeta,
} from "@/lib/meta";
import {
  getLoginLogs,
  getOperationLogs,
  type LoginLog,
  type OperationLog,
} from "@/services/log";
import { useAuthStore } from "@/stores/auth/auth-provider";

interface RecentParams {
  pageNum: number;
  pageSize: number;
}

function useRecentLogs<T>(
  loader: (
    params: RecentParams,
    signal?: AbortSignal,
  ) => Promise<{ rows: T[]; total?: number }>,
  enabled: boolean,
) {
  const { data, loading, error, refresh } = usePaginatedList<T, RecentParams>({
    fetcher: async (params, signal) => {
      const result = await loader(params, signal);
      return { rows: result.rows, total: result.total ?? result.rows.length };
    },
    defaultParams: { pageNum: 1, pageSize: 5 },
    enabled,
    silentError: true,
    errorMessage: "加载失败，请重试",
  });

  return { data, loading, error, retry: refresh };
}

function ActivityPlaceholder({
  loading,
  error,
  empty,
  onRetry,
}: {
  loading: boolean;
  error: string | null;
  empty: string;
  onRetry: () => void;
}) {
  if (loading) {
    return (
      <div className="space-y-3 p-4">
        {Array.from({ length: 3 }).map((_, index) => (
          <Skeleton key={index} className="h-10 w-full" />
        ))}
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-col items-center gap-2 p-6 text-center text-muted-foreground text-sm">
        <p>{error}</p>
        <Button variant="outline" size="sm" onClick={onRetry}>
          重试
        </Button>
      </div>
    );
  }

  return (
    <p className="p-6 text-center text-muted-foreground text-sm">{empty}</p>
  );
}

function LoginActivity({ enabled }: { enabled: boolean }) {
  const { data, loading, error, retry } = useRecentLogs<LoginLog>(
    (params, signal) => getLoginLogs(params, signal),
    enabled,
  );

  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2">
            <LogIn className="size-4 text-muted-foreground" />
            <div>
              <CardTitle className="text-base">最近登录</CardTitle>
              <CardDescription>最近的账号登录记录</CardDescription>
            </div>
          </div>
          {enabled && (
            <Button asChild variant="ghost" size="sm" className="gap-1">
              <Link to="/system/logs/login">
                查看全部
                <ArrowRight className="size-3.5" />
              </Link>
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="p-0">
        {!enabled ? (
          <p className="p-6 text-center text-muted-foreground text-sm">
            无权限查看
          </p>
        ) : data.length === 0 ? (
          <ActivityPlaceholder
            loading={loading}
            error={error}
            empty="暂无登录记录"
            onRetry={retry}
          />
        ) : (
          <ul className="divide-y divide-border/70">
            {data.map((log) => (
              <li key={log.id} className="flex items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-sm">
                    {log.username}
                  </div>
                  <div
                    className="truncate text-muted-foreground text-xs"
                    data-testid="activity-meta"
                  >
                    {log.ipaddr || "-"} · {formatDateTime(log.loginTime)}
                  </div>
                </div>
                <MetaBadge
                  meta={getStatusMeta(LOGIN_STATUS_META, log.status)}
                />
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function OperationActivity({ enabled }: { enabled: boolean }) {
  const { data, loading, error, retry } = useRecentLogs<OperationLog>(
    (params, signal) => getOperationLogs(params, signal),
    enabled,
  );

  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2">
            <FileClock className="size-4 text-muted-foreground" />
            <div>
              <CardTitle className="text-base">最近操作</CardTitle>
              <CardDescription>最近的管理操作记录</CardDescription>
            </div>
          </div>
          {enabled && (
            <Button asChild variant="ghost" size="sm" className="gap-1">
              <Link to="/system/logs/operation">
                查看全部
                <ArrowRight className="size-3.5" />
              </Link>
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="p-0">
        {!enabled ? (
          <p className="p-6 text-center text-muted-foreground text-sm">
            无权限查看
          </p>
        ) : data.length === 0 ? (
          <ActivityPlaceholder
            loading={loading}
            error={error}
            empty="暂无操作记录"
            onRetry={retry}
          />
        ) : (
          <ul className="divide-y divide-border/70">
            {data.map((log) => (
              <li key={log.id} className="flex items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-sm">
                    {log.title || "-"}
                  </div>
                  <div
                    className="truncate text-muted-foreground text-xs"
                    data-testid="activity-meta"
                  >
                    {log.operName || "-"} · {formatDateTime(log.operTime)}
                  </div>
                </div>
                <MetaBadge
                  meta={
                    BUSINESS_TYPE_META[log.businessType] ?? {
                      label: `业务 ${log.businessType}`,
                      className: "border-muted-foreground/30",
                    }
                  }
                />
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export function RecentActivity() {
  const permissions = useAuthStore((s) => s.permissions);
  const can = (permission: string) => hasPermission(permissions, permission);

  return (
    <div className="grid gap-4 xl:grid-cols-2" data-testid="recent-activity">
      <LoginActivity enabled={can(PERMISSIONS.monitorLogininforList)} />
      <OperationActivity enabled={can(PERMISSIONS.monitorOperlogList)} />
    </div>
  );
}
