import { useCallback } from "react";
import { toast } from "sonner";
import { getErrorMessage, logError } from "@/lib/api-error";

interface UseDeleteHandlerOptions<T> {
  /** 删除 API 调用函数 */
  deleteApi: (id: string) => Promise<unknown>;
  /** 选中要删除的实体 */
  selected: T | null;
  /** 设置提交中状态 */
  setSubmitting: (v: boolean) => void;
  /** 关闭删除对话框 */
  close: () => void;
  /** 刷新列表回调 */
  onRefresh: () => void;
  /** 实体名称（如"用户"、"角色"），用于 toast 提示 */
  entityName: string;
  /** 成功后的额外回调 */
  onSuccess?: () => void;
  /**
   * 删除接口返回值的回调
   *
   * 用于在删除产生副作用时追加提示（如删除部门会同步移除其他角色的
   * 自定义数据权限）。默认成功 toast 保持不变。
   */
  onDeleted?: (result: unknown) => void;
  /** 自定义错误处理 */
  onError?: (error: unknown) => void;
  /**
   * 自定义获取 ID 的函数
   *
   * 默认使用 `(selected as any).id`。当实体主键不是 `id` 字段时（如 SysMenu 使用 menuId），
   * 传入此函数自定义 ID 获取逻辑，避免在每个页面手动实现删除逻辑。
   *
   * @example
   * ```tsx
   * getId: (item) => (item as SysMenu).menuId
   * ```
   */
  getId?: (item: T) => string;
}

/**
 * 通用删除处理 Hook
 *
 * 封装 CRUD 页面中删除操作的重复模式：
 * 1. 校验 selected 不为空
 * 2. 设置 submitting 状态
 * 3. 调用删除 API
 * 4. 成功后 toast + close + refresh
 * 5. 失败后 toast error
 * 6. finally 重置 submitting
 *
 * 消除各 CRUD 页面中 7+ 处重复的 handleDelete 函数。
 *
 * @example
 * ```tsx
 * const handleDelete = useDeleteHandler({
 *   deleteApi: deleteUser,
 *   selected: dialog.selected,
 *   setSubmitting: dialog.setSubmitting,
 *   close: dialog.close,
 *   onRefresh,
 *   entityName: '用户',
 * });
 * ```
 */
export function useDeleteHandler<T>({
  deleteApi,
  selected,
  setSubmitting,
  close,
  onRefresh,
  entityName,
  onSuccess,
  onDeleted,
  onError,
  getId,
}: UseDeleteHandlerOptions<T>) {
  return useCallback(async () => {
    if (!selected) return;

    const id = getId
      ? getId(selected)
      : (selected as unknown as { id: string }).id;

    if (typeof id !== "string" || !id.trim()) return;

    setSubmitting(true);
    try {
      const result = await deleteApi(id);
      toast.success(`${entityName}删除成功`);
      close();
      // 业务回调失败不能反向标记为「删除失败」：数据已经删除，
      // 用户重试只会得到 404。每个回调独立兜底，避免前一个抛错导致列表不刷新。
      for (const callback of [
        () => onDeleted?.(result),
        () => onSuccess?.(),
        () => onRefresh(),
      ]) {
        try {
          callback();
        } catch (callbackError) {
          logError(`${entityName}删除成功但后续刷新失败`, callbackError);
        }
      }
    } catch (error) {
      logError(`删除${entityName}失败`, error);
      toast.error(getErrorMessage(error, `删除${entityName}失败`));
      onError?.(error);
    } finally {
      setSubmitting(false);
    }
  }, [
    deleteApi,
    selected,
    setSubmitting,
    close,
    onRefresh,
    entityName,
    onSuccess,
    onDeleted,
    onError,
    getId,
  ]);
}
