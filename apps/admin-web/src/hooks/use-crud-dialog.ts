import { useCallback, useMemo, useState } from "react";

/** CRUD 对话框动作类型 */
export type CrudAction = "create" | "edit" | "delete" | null;

export interface UseCrudDialogReturn<T> {
  /** 当前对话框动作 */
  action: CrudAction;
  /** 当前选中的实体（编辑/删除时使用） */
  selected: T | null;
  /** 表单提交中标记 */
  submitting: boolean;
  /** 对话框是否打开 */
  isOpen: boolean;
  /** 是否为创建模式 */
  isCreate: boolean;
  /** 是否为编辑模式 */
  isEdit: boolean;
  /** 是否为删除模式 */
  isDelete: boolean;
  /** 设置提交中状态 */
  setSubmitting: (v: boolean) => void;
  /** 打开创建对话框 */
  openCreate: () => void;
  /** 打开编辑对话框 */
  openEdit: (item: T) => void;
  /** 打开删除确认 */
  openDelete: (item: T) => void;
  /** 关闭对话框并重置状态 */
  close: () => void;
}

/**
 * 通用 CRUD 对话框状态管理 Hook
 *
 * 封装了创建/编辑/删除对话框的开关、选中项、提交中状态等常见逻辑，
 * 消除各 CRUD 页面中重复的 useState 模式。
 *
 * @example
 * ```tsx
 * const dialog = useCrudDialog<SysUser>();
 *
 * // 打开编辑
 * dialog.openEdit(user);
 *
 * // 在 JSX 中使用
 * <Dialog open={dialog.isCreate || dialog.isEdit} onOpenChange={...}>
 *   ...
 * </Dialog>
 * ```
 */
export function useCrudDialog<T>(): UseCrudDialogReturn<T> {
  const [action, setAction] = useState<CrudAction>(null);
  const [selected, setSelected] = useState<T | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const openCreate = useCallback(() => {
    setSelected(null);
    setAction("create");
    setSubmitting(false);
  }, []);

  const openEdit = useCallback((item: T) => {
    setSelected(item);
    setAction("edit");
    setSubmitting(false);
  }, []);

  const openDelete = useCallback((item: T) => {
    setSelected(item);
    setAction("delete");
    setSubmitting(false);
  }, []);

  const close = useCallback(() => {
    setAction(null);
    setSelected(null);
    setSubmitting(false);
  }, []);

  return useMemo(
    () => ({
      action,
      selected,
      submitting,
      isOpen: action !== null,
      isCreate: action === "create",
      isEdit: action === "edit",
      isDelete: action === "delete",
      setSubmitting,
      openCreate,
      openEdit,
      openDelete,
      close,
    }),
    [action, close, openCreate, openDelete, openEdit, selected, submitting],
  );
}
