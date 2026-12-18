/**
 * @file 日志批量清理任务状态提示
 *
 * 展示后台清理任务的排队、执行进度、完成结果或失败原因。
 * 操作日志与登录日志共用；任务执行中不可关闭，终结后允许清除提示。
 */
import { AlertCircle, CheckCircle2, Loader2, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { LogCleanupTaskResponse } from "@/types/api";

interface LogCleanupStatusProps {
  /** 最近一次查询到的任务状态 */
  task: LogCleanupTaskResponse | null;
  /** 是否仍在轮询（排队或执行中） */
  active: boolean;
  /** 清除已完成/失败任务的状态提示 */
  onDismiss?: () => void;
}

/** 日志清理任务状态条 */
export function LogCleanupStatus({
  task,
  active,
  onDismiss,
}: LogCleanupStatusProps) {
  if (!task) return null;

  const failed = task.status === "failed";
  const completed = task.status === "completed";
  const pending = task.status === "queued" || task.status === "running";

  const text =
    task.status === "queued"
      ? "日志清理排队中，请稍候…"
      : task.status === "running"
        ? `日志清理中：已清理 ${task.deleted} 条`
        : completed
          ? `日志清理完成：共清理 ${task.deleted} 条`
          : `日志清理失败：${task.error ?? "请稍后重试"}`;

  const hints: string[] = [];
  if (completed && task.truncated) {
    hints.push("已达到单轮处理上限，可能仍有积压，请稍后再次清理。");
  }
  if (completed && task.conflicted) {
    hints.push("部分日志与归档记录存在冲突，已跳过未清理。");
  }

  return (
    <div
      role={failed ? "alert" : "status"}
      aria-live={failed ? "assertive" : "polite"}
      className={cn(
        "mx-4 flex items-start gap-2 rounded-md border px-3 py-2 text-sm",
        failed && "border-destructive/40 bg-destructive/10 text-destructive",
        completed &&
          "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
        pending && "border-border bg-muted/50 text-foreground",
      )}
    >
      {pending ? (
        <Loader2
          className="mt-0.5 size-4 shrink-0 animate-spin"
          aria-hidden="true"
        />
      ) : failed ? (
        <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      ) : (
        <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      )}
      <div className="min-w-0 flex-1 space-y-0.5">
        <p>{text}</p>
        {pending && (
          <p className="text-muted-foreground text-xs">
            清理在服务端后台执行，离开页面不会中断任务。
          </p>
        )}
        {hints.map((hint) => (
          <p key={hint} className="text-xs">
            {hint}
          </p>
        ))}
      </div>
      {!active && onDismiss && (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="关闭清理状态提示"
          onClick={onDismiss}
        >
          <X />
        </Button>
      )}
    </div>
  );
}
