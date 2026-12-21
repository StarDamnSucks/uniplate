import { useEffect, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { DiscardConfirmDialog } from "@/components/crud/discard-confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

interface CrudFormDialogProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  /** form 的 submit 事件处理函数 */
  onSubmit: (event: React.FormEvent<HTMLFormElement>) => void | Promise<void>;
  submitting: boolean;
  submitDisabled?: boolean;
  /** 表单是否有未保存修改；为真时关闭弹窗需二次确认 */
  isDirty?: boolean;
  children: ReactNode;
  /** DialogContent 宽度类，默认 sm:max-w-lg */
  maxWidthClassName?: string;
  /** DialogFooter 样式，默认 mt-4；长表单可传 sticky */
  footerClassName?: string;
}

/**
 * CRUD 表单弹窗外壳
 *
 * 统一 Dialog/Header/Form/Footer 结构，业务表单只负责字段与校验。
 */
export function CrudFormDialog({
  open,
  onClose,
  title,
  description,
  onSubmit,
  submitting,
  submitDisabled = false,
  isDirty = false,
  children,
  maxWidthClassName = "sm:max-w-lg",
  footerClassName = "mt-4",
}: CrudFormDialogProps) {
  const [discardOpen, setDiscardOpen] = useState(false);

  useEffect(() => {
    if (!open) setDiscardOpen(false);
  }, [open]);

  const requestClose = () => {
    if (submitting) return;
    if (isDirty) {
      setDiscardOpen(true);
      return;
    }
    onClose();
  };

  return (
    <>
      <Dialog open={open} onOpenChange={(next) => !next && requestClose()}>
        <DialogContent className={maxWidthClassName}>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description && (
              <DialogDescription>{description}</DialogDescription>
            )}
          </DialogHeader>

          <form
            onSubmit={(event) => {
              void onSubmit(event);
            }}
            noValidate
          >
            {children}
            <DialogFooter className={cn(footerClassName)}>
              <Button
                type="button"
                variant="outline"
                onClick={requestClose}
                disabled={submitting}
              >
                取消
              </Button>
              <Button type="submit" disabled={submitting || submitDisabled}>
                {submitting ? "保存中..." : "保存"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <DiscardConfirmDialog
        open={discardOpen}
        onOpenChange={setDiscardOpen}
        onDiscard={onClose}
      />
    </>
  );
}
