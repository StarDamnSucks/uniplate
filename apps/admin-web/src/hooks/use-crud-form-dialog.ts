import type { FieldValues, UseFormReturn } from "react-hook-form";
import { toast } from "sonner";

import { getErrorMessage, logError } from "@/lib/api-error";
import { useSubmitGuard } from "@/hooks/use-submit-guard";

interface UseCrudFormDialogOptions<T extends FieldValues> {
  /** react-hook-form 实例 */
  form: UseFormReturn<T>;
  /** 保存成功后的回调（通常是关闭弹窗 + 刷新列表） */
  onSuccess: () => void;
  /** 实际保存逻辑；返回 false 表示业务校验未通过，不触发 onSuccess */
  submit: (values: T) => Promise<boolean | void>;
  /** 日志与默认错误提示文案 */
  errorMessage: string;
  /** 自定义错误处理（如把服务端字段错误写回表单） */
  onError?: (error: unknown, message: string) => void;
}

/**
 * CRUD 表单弹窗提交逻辑
 *
 * 统一处理双击保护、错误提示与 submitting 状态，业务表单只保留字段与保存规则。
 */
export function useCrudFormDialog<T extends FieldValues>({
  form,
  onSuccess,
  submit,
  errorMessage,
  onError,
}: UseCrudFormDialogOptions<T>) {
  const { submitting, beginSubmit, endSubmit } = useSubmitGuard();

  const handleSubmit = form.handleSubmit(async (values) => {
    if (!beginSubmit()) return;
    try {
      const result = await submit(values);
      if (result === false) return;
      onSuccess();
    } catch (error) {
      logError(errorMessage, error);
      const message = getErrorMessage(error, errorMessage);
      onError?.(error, message);
      toast.error(message);
    } finally {
      endSubmit();
    }
  });

  return { submitting, handleSubmit };
}
