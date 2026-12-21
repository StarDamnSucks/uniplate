/**
 * @file 表单字段错误提示
 *
 * 统一使用 shadcn `ui/field` 的 FieldError 展示样式，
 * 为 CRUD 对话框提供简化的 `message` API。
 */
import { FieldError as UiFieldError } from "@/components/ui/field";

export function FieldError({
  id,
  message,
  className,
}: {
  id?: string | undefined;
  message?: string | undefined;
  className?: string | undefined;
}) {
  if (!message) return null;
  return <UiFieldError id={id} className={className} errors={[{ message }]} />;
}
