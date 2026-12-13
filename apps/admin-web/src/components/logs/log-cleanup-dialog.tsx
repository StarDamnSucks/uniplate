/**
 * @file 日志批量清理对话框
 *
 * 操作日志与登录日志共用，统一日期上限与提交行为。
 * 含日期输入的表单使用 Dialog（而非 AlertDialog），符合项目约定。
 */
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface LogCleanupDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  /** 日期输入框 id，需在页面内唯一 */
  inputId: string;
  date: string;
  onDateChange: (date: string) => void;
  /** 允许清理的最晚日期（YYYY-MM-DD） */
  maxDate: string;
  submitting: boolean;
  onConfirm: () => void;
}

export function LogCleanupDialog({
  open,
  onOpenChange,
  title,
  description,
  inputId,
  date,
  onDateChange,
  maxDate,
  submitting,
  onConfirm,
}: LogCleanupDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-2">
          <Label htmlFor={inputId}>清理日期</Label>
          <Input
            id={inputId}
            type="date"
            max={maxDate}
            value={date}
            onChange={(event) => onDateChange(event.target.value)}
          />
          <p className="text-muted-foreground text-xs">
            仅允许清理 7 天前的日志
          </p>
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={submitting}
          >
            取消
          </Button>
          <Button
            type="button"
            onClick={onConfirm}
            disabled={submitting || !date || date > maxDate}
          >
            清理
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
