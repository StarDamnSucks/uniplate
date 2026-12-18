/**
 * @file 用户批量状态/删除操作
 *
 * 从用户列表组件中抽出的批量操作与二次确认状态，避免表格组件继续膨胀。
 */
import { useCallback, useState } from "react";
import { toast } from "sonner";
import { STATUS, type Status } from "@uniplate/contracts/client";

import { getErrorMessage, logError } from "@/lib/api-error";
import {
  batchDeleteUsers,
  batchUpdateUserStatus,
  updateUser,
  type SysUser,
} from "@/services/user";

/** 停用确认状态 */
export interface UserStatusConfirmState {
  mode: "single" | "batch";
  ids: string[];
  status: Status;
  title: string;
  description: string;
}

interface UseUserBatchActionsOptions {
  users: SysUser[];
  /** 读取当前页已选用户 ID（延迟到操作执行时取值，避免与表格创建顺序耦合） */
  getSelectedIds: () => string[];
  resetSelection: () => void;
  onRefresh: () => void;
}

/** 用户批量操作 Hook */
export function useUserBatchActions({
  users,
  getSelectedIds,
  resetSelection,
  onRefresh,
}: UseUserBatchActionsOptions) {
  const [togglingUserId, setTogglingUserId] = useState<string | null>(null);
  const [batchSubmitting, setBatchSubmitting] = useState(false);
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [statusConfirm, setStatusConfirm] =
    useState<UserStatusConfirmState | null>(null);

  const applySingleStatus = useCallback(
    async (user: SysUser, status: Status) => {
      setTogglingUserId(user.id);
      try {
        await updateUser(user.id, { status });
        toast.success(status === STATUS.ENABLED ? "账户已启用" : "账户已停用");
        onRefresh();
      } catch (error) {
        logError("更新用户状态失败", error);
        toast.error(getErrorMessage(error, "更新用户状态失败"));
      } finally {
        setTogglingUserId(null);
      }
    },
    [onRefresh],
  );

  // 快捷启用/停用账户：停用前二次确认，启用直接执行
  const handleToggleStatus = useCallback(
    (user: SysUser) => {
      if (togglingUserId != null) return;

      if (user.status === STATUS.ENABLED) {
        setStatusConfirm({
          mode: "single",
          ids: [user.id],
          status: STATUS.DISABLED,
          title: "停用账户",
          description: `确认停用「${user.nickname}」？停用后该用户将无法登录。`,
        });
        return;
      }

      void applySingleStatus(user, STATUS.ENABLED);
    },
    [applySingleStatus, togglingUserId],
  );

  const applyBatchStatus = useCallback(
    async (status: Status, ids: string[]) => {
      setBatchSubmitting(true);
      try {
        await batchUpdateUserStatus(ids, status);
        toast.success(
          `已${status === STATUS.ENABLED ? "启用" : "停用"} ${ids.length} 个账户`,
        );
        resetSelection();
        onRefresh();
      } catch (error) {
        logError("批量更新用户状态失败", error);
        toast.error(getErrorMessage(error, "批量更新用户状态失败"));
      } finally {
        setBatchSubmitting(false);
      }
    },
    [onRefresh, resetSelection],
  );

  // 批量停用前二次确认，批量启用直接执行
  const handleBatchStatus = useCallback(
    (status: Status) => {
      const selectedIds = getSelectedIds();
      if (selectedIds.length === 0 || batchSubmitting) return;

      if (status === STATUS.DISABLED) {
        setStatusConfirm({
          mode: "batch",
          ids: selectedIds,
          status: STATUS.DISABLED,
          title: "批量停用用户",
          description: `确认停用已选中的 ${selectedIds.length} 个账户？停用后这些用户将无法登录。`,
        });
        return;
      }

      void applyBatchStatus(STATUS.ENABLED, selectedIds);
    },
    [applyBatchStatus, batchSubmitting, getSelectedIds],
  );

  const confirmStatusChange = useCallback(async () => {
    if (!statusConfirm) return;
    const target = statusConfirm;
    setStatusConfirm(null);

    if (target.mode === "single") {
      const user = users.find((item) => item.id === target.ids[0]);
      if (!user) {
        toast.error("目标用户已不在当前列表，请刷新后重试");
        return;
      }
      await applySingleStatus(user, target.status);
      return;
    }

    await applyBatchStatus(target.status, target.ids);
  }, [applyBatchStatus, applySingleStatus, statusConfirm, users]);

  const handleBatchDelete = useCallback(async () => {
    const selectedIds = getSelectedIds();
    if (selectedIds.length === 0 || batchSubmitting) return;

    setBatchSubmitting(true);
    try {
      await batchDeleteUsers(selectedIds);
      toast.success(`已删除 ${selectedIds.length} 个用户`);
      setBatchDeleteOpen(false);
      resetSelection();
      onRefresh();
    } catch (error) {
      logError("批量删除用户失败", error);
      toast.error(getErrorMessage(error, "批量删除用户失败"));
    } finally {
      setBatchSubmitting(false);
    }
  }, [batchSubmitting, getSelectedIds, onRefresh, resetSelection]);

  return {
    togglingUserId,
    batchSubmitting,
    batchDeleteOpen,
    setBatchDeleteOpen,
    statusConfirm,
    setStatusConfirm,
    handleToggleStatus,
    handleBatchStatus,
    confirmStatusChange,
    handleBatchDelete,
  };
}
