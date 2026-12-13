/**
 * @file 操作日志详情对话框
 */
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { MetaBadge } from "@/components/crud/status-badge";
import { BUSINESS_TYPE_META, LOG_STATUS_META } from "@/lib/meta";
import { cn, formatDateTime } from "@/lib/utils";
import type { OperationLog } from "@/services/log";

interface OperationLogDetailDialogProps {
  target: OperationLog | null;
  loading: boolean;
  /** 详情加载失败时的错误文案；有值时不再渲染半截详情 */
  error?: string | null;
  /** 失败后的重试回调 */
  onRetry?: () => void;
  onClose: () => void;
}

/** 操作日志详情对话框 */
export function OperationLogDetailDialog({
  target,
  loading,
  error,
  onRetry,
  onClose,
}: OperationLogDetailDialogProps) {
  return (
    <Dialog
      open={Boolean(target)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            操作日志详情
            {target && (
              <MetaBadge
                meta={
                  LOG_STATUS_META[target.status] ?? {
                    label: String(target.status),
                    className: "border-muted-foreground/30",
                  }
                }
              />
            )}
          </DialogTitle>
          <DialogDescription>
            操作 ID: {target?.id} · 操作时间:{" "}
            {target ? formatDateTime(target.operTime) : ""}
          </DialogDescription>
        </DialogHeader>

        <Separator />

        {loading && (
          <p className="text-sm text-muted-foreground" role="status">
            正在加载详情...
          </p>
        )}

        {error && !loading && (
          <div className="flex flex-col items-start gap-2">
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
            {onRetry && (
              <Button variant="outline" size="sm" onClick={onRetry}>
                重试
              </Button>
            )}
          </div>
        )}

        {/* 失败时不渲染半截摘要：缺大字段会让用户误判「日志没有参数」 */}
        {target && !error && (
          <div className="grid gap-4 sm:grid-cols-2">
            <DetailField label="标题" value={target.title} />
            <DetailField label="操作人" value={target.operName || "-"} />
            <DetailField label="部门" value={target.deptName || "-"} />
            <DetailField
              label="业务类型"
              value={
                BUSINESS_TYPE_META[target.businessType]?.label ??
                `业务 ${target.businessType}`
              }
            />
            <DetailField label="请求方法" value={target.requestMethod || "-"} />
            <DetailField
              label="请求 URL"
              value={target.operUrl || "-"}
              className="sm:col-span-2"
            />
            <DetailField label="IP 地址" value={target.operIp || "-"} />
            <DetailField label="登录地点" value={target.operLocation || "-"} />
            <DetailField label="耗时" value={`${target.costTime} ms`} />
            <DetailField
              label="操作时间"
              value={formatDateTime(target.operTime)}
            />
            {target.operParam && (
              <DetailField
                label="请求参数"
                value={target.operParam}
                className="sm:col-span-2"
                isCode
              />
            )}
            {target.jsonResult && (
              <DetailField
                label="响应结果"
                value={target.jsonResult}
                className="sm:col-span-2"
                isCode
              />
            )}
            {target.errorMsg && (
              <DetailField
                label="错误信息"
                value={target.errorMsg}
                className="sm:col-span-2"
                isCode
              />
            )}
          </div>
        )}

        <div className="flex justify-end">
          <Button variant="outline" onClick={onClose}>
            关闭
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** 详情字段展示组件 */
function DetailField({
  label,
  value,
  className,
  isCode,
}: {
  label: string;
  value: string;
  className?: string;
  isCode?: boolean;
}) {
  return (
    <div className={cn("grid gap-1", className)}>
      <span className="text-muted-foreground text-xs">{label}</span>
      {isCode ? (
        <pre className="max-h-32 overflow-y-auto rounded-md bg-muted/50 p-2 font-mono text-xs whitespace-pre-wrap break-all">
          {value || "-"}
        </pre>
      ) : (
        <span className="text-sm">{value || "-"}</span>
      )}
    </div>
  );
}
