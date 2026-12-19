import { memo, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

interface DeleteConfirmDialogProps {
  /** 是否打开 */
  open: boolean;
  /** 关闭回调 */
  onClose: () => void;
  /** 确认删除回调 */
  onConfirm: () => void | Promise<void>;
  /** 提交中标记 */
  loading?: boolean | undefined;
  /** 删除对象的名称（用于显示 "确认删除「xxx」？"） */
  itemName?: string | undefined;
  /** 删除对象的额外标识（如用户名） */
  itemIdentifier?: string | undefined;
  /** 自定义标题 */
  title?: string | undefined;
  /** 自定义描述 */
  description?: ReactNode;
  /** 实体类型名称（如"用户"、"角色"） */
  entityName?: string | undefined;
  /** 确认按钮文案，默认“确认删除” */
  confirmText?: string | undefined;
}

/**
 * 通用删除确认对话框
 *
 * 封装一致的删除确认交互：标题 + 描述 + 取消/删除按钮。
 * 消除各 CRUD 页面重复的删除 Dialog 代码。
 */
export const DeleteConfirmDialog = memo(function DeleteConfirmDialog({
  open,
  onClose,
  onConfirm,
  loading = false,
  itemName,
  itemIdentifier,
  title,
  description,
  entityName,
  confirmText,
}: DeleteConfirmDialogProps) {
  const displayTitle = title ?? `删除${entityName ?? "记录"}`;

  const displayDescription =
    description ??
    (itemName ? (
      <>
        确认删除
        <span className="font-medium text-foreground">「{itemName}」</span>
        {itemIdentifier ? `（${itemIdentifier}）` : ""}
        ？此操作不可撤销。
      </>
    ) : (
      "确认删除此记录？此操作不可撤销。"
    ));

  return (
    <AlertDialog open={open} onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{displayTitle}</AlertDialogTitle>
          <AlertDialogDescription>{displayDescription}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button variant="outline" onClick={onClose} disabled={loading}>
            取消
          </Button>
          <Button
            variant="destructive"
            onClick={() => {
              void onConfirm();
            }}
            disabled={loading}
          >
            {loading ? "删除中..." : (confirmText ?? "确认删除")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
});
