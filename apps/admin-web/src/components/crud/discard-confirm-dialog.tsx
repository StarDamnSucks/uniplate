/**
 * @file 未保存修改确认对话框
 *
 * 供表单弹窗在关闭前统一确认，避免误按 ESC 或点击遮罩丢失已填写内容。
 */
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

interface DiscardConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 确认放弃修改后的回调 */
  onDiscard: () => void;
  /** 确认文案，默认“放弃未保存的修改？” */
  title?: string;
  description?: string;
}

export function DiscardConfirmDialog({
  open,
  onOpenChange,
  onDiscard,
  title = "放弃未保存的修改？",
  description = "当前填写的内容尚未保存，关闭后将丢失。",
}: DiscardConfirmDialogProps) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>继续编辑</AlertDialogCancel>
          <AlertDialogAction
            onClick={(event) => {
              event.preventDefault();
              onOpenChange(false);
              onDiscard();
            }}
          >
            放弃修改
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
