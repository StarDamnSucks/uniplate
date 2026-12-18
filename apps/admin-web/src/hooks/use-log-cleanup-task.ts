/**
 * @file 日志批量清理后台任务轮询 Hook
 *
 * 提交清理后接口只返回任务 ID，归档与删除在服务端后台执行。
 * 本 Hook 负责按固定间隔查询任务进度，终结时提示结果并按需刷新列表。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { getErrorMessage, logError } from "@/lib/api-error";
import { getLogCleanupTask } from "@/services/log";
import type { LogCleanupTaskResponse } from "@/types/api";

/** 轮询间隔（毫秒） */
export const LOG_CLEANUP_POLL_INTERVAL_MS = 1500;

interface UseLogCleanupTaskOptions {
  /** 任务完成后刷新列表的回调 */
  onRefresh: () => void;
}

/** 判断任务是否仍处于排队或执行中 */
export function isLogCleanupTaskActive(
  task: LogCleanupTaskResponse | null,
): boolean {
  return task?.status === "queued" || task?.status === "running";
}

/**
 * 跟踪一个日志批量清理任务
 *
 * @returns task 最近一次查询到的任务状态；active 是否仍在轮询；
 * trackTask 开始跟踪新任务；clearTask 清除状态提示（轮询中无效）
 */
export function useLogCleanupTask({ onRefresh }: UseLogCleanupTaskOptions) {
  const [task, setTask] = useState<LogCleanupTaskResponse | null>(null);
  const [taskId, setTaskId] = useState<string | null>(null);
  const refreshRef = useRef(onRefresh);

  useEffect(() => {
    refreshRef.current = onRefresh;
  }, [onRefresh]);

  useEffect(() => {
    if (!taskId) return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const poll = async () => {
      try {
        const next = await getLogCleanupTask(taskId);
        if (cancelled) return;
        setTask(next);
        if (next.status === "queued" || next.status === "running") {
          timer = setTimeout(() => {
            void poll();
          }, LOG_CLEANUP_POLL_INTERVAL_MS);
          return;
        }

        // 先停止轮询，避免终结状态被重复通知
        setTaskId(null);
        if (next.status === "completed") {
          if (next.truncated || next.conflicted) {
            const extras: string[] = [];
            if (next.truncated) {
              extras.push("已达到单轮处理上限，可能仍有积压，请稍后再次清理");
            }
            if (next.conflicted) {
              extras.push("部分日志与归档记录冲突，已跳过未清理");
            }
            toast.warning(
              `日志清理完成，共清理 ${next.deleted} 条；${extras.join("；")}`,
            );
          } else {
            toast.success(`日志清理完成，共清理 ${next.deleted} 条`);
          }
          refreshRef.current();
        } else {
          toast.error(next.error ?? "日志清理失败，请稍后重试");
        }
      } catch (error) {
        if (cancelled) return;
        logError("查询日志清理任务失败", error);
        toast.error(getErrorMessage(error, "查询日志清理任务失败"));
        setTaskId(null);
      }
    };

    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [taskId]);

  /** 开始跟踪新提交的任务 */
  const trackTask = useCallback((nextTaskId: string) => {
    setTask(null);
    setTaskId(nextTaskId);
  }, []);

  /** 清除已完成/失败任务的状态提示（轮询进行中时无效果） */
  const clearTask = useCallback(() => {
    setTask(null);
  }, []);

  return {
    task,
    active: taskId !== null,
    trackTask,
    clearTask,
  };
}
