import type { ReactNode } from "react";

import { cn } from "@/lib/utils";
import { Label } from "@/components/ui/label";
import { FieldError } from "@/components/forms/field-error";

interface FormFieldProps {
  /** 关联控件 id，同时作为错误提示的默认 id 前缀 */
  id?: string | undefined;
  /** 字段标签 */
  label: ReactNode;
  /** 标签行右侧的附加内容（如“查看明文”按钮） */
  labelAction?: ReactNode;
  /** 校验错误信息 */
  error?: string | undefined;
  /** 自定义错误提示 id（默认 `${id}-error`） */
  errorId?: string | undefined;
  /** 控件下方的辅助说明 */
  description?: ReactNode;
  /** 错误与说明之后的附加内容 */
  footer?: ReactNode;
  /** 必填标记 */
  required?: boolean;
  /** 外层容器类名 */
  className?: string;
  /** 标签类名 */
  labelClassName?: string;
  children: ReactNode;
}

/**
 * 受控表单字段
 *
 * 统一 Label + 控件 + 错误提示 + 辅助说明的布局，避免各表单重复手写。
 */
export function FormField({
  id,
  label,
  labelAction,
  error,
  errorId,
  description,
  footer,
  required = false,
  className,
  labelClassName,
  children,
}: FormFieldProps) {
  const labelNode = (
    <Label htmlFor={id} className={labelClassName}>
      {label}
      {required && (
        <>
          {" "}
          <span aria-hidden="true" className="text-destructive">
            *
          </span>
        </>
      )}
    </Label>
  );

  return (
    <div className={cn("grid content-start gap-2", className)}>
      {labelAction ? (
        <div className="flex items-center justify-between gap-2">
          {labelNode}
          {labelAction}
        </div>
      ) : (
        labelNode
      )}
      {children}
      <FieldError
        id={errorId ?? (id ? `${id}-error` : undefined)}
        message={error}
      />
      {description && (
        <p className="text-muted-foreground text-xs">{description}</p>
      )}
      {footer}
    </div>
  );
}
