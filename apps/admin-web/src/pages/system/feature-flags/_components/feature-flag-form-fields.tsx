/**
 * @file 功能开关表单字段
 */

import { Controller, type UseFormReturn } from "react-hook-form";

import { FormField } from "@/components/forms/form-field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";

import type { FeatureFlagFormValues } from "./feature-flag-form-payload";

interface FeatureFlagFormFieldsProps {
  form: UseFormReturn<FeatureFlagFormValues>;
  /** 编辑时开关标识只读（业务代码按 key 引用开关） */
  isEdit: boolean;
}

/** 功能开关表单字段区 */
export function FeatureFlagFormFields({
  form,
  isEdit,
}: FeatureFlagFormFieldsProps) {
  const { errors } = form.formState;

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <FormField
        id="flagKey"
        label="开关标识"
        required
        error={errors.flagKey?.message}
        description={
          isEdit
            ? "开关标识创建后不可修改"
            : "小写字母开头，可包含数字、下划线、连字符和点"
        }
      >
        <Input
          id="flagKey"
          placeholder="如 new-dashboard"
          disabled={isEdit}
          aria-invalid={!!errors.flagKey}
          aria-describedby={errors.flagKey ? "flagKey-error" : undefined}
          {...form.register("flagKey")}
        />
      </FormField>

      <FormField
        id="rolloutPercent"
        label="灰度百分比"
        error={errors.rolloutPercent?.message}
        description="0-100 的整数；按用户 ID 稳定分桶，同一用户结果不变"
      >
        <Input
          id="rolloutPercent"
          type="number"
          min={0}
          max={100}
          placeholder="0"
          aria-invalid={!!errors.rolloutPercent}
          aria-describedby={
            errors.rolloutPercent ? "rolloutPercent-error" : undefined
          }
          {...form.register("rolloutPercent")}
        />
      </FormField>

      <FormField
        id="enabled"
        label="总开关"
        description="关闭时所有用户都走旧路径（默认关闭）"
      >
        <Controller
          control={form.control}
          name="enabled"
          render={({ field }) => (
            <Switch
              id="enabled"
              checked={field.value}
              onCheckedChange={field.onChange}
              aria-label="总开关"
            />
          )}
        />
      </FormField>

      <FormField
        id="description"
        label="说明"
        error={errors.description?.message}
        className="sm:col-span-2"
      >
        <Textarea
          id="description"
          rows={2}
          placeholder="这个开关控制什么能力"
          aria-invalid={!!errors.description}
          aria-describedby={
            errors.description ? "description-error" : undefined
          }
          {...form.register("description")}
        />
      </FormField>

      <FormField
        id="targetUserIds"
        label="用户白名单"
        error={errors.targetUserIds?.message}
        description="逗号分隔的用户 ID；命中后直接开启，不受百分比限制"
      >
        <Input
          id="targetUserIds"
          placeholder="如 1,2,3（留空表示不限制）"
          aria-invalid={!!errors.targetUserIds}
          aria-describedby={
            errors.targetUserIds ? "targetUserIds-error" : undefined
          }
          {...form.register("targetUserIds")}
        />
      </FormField>

      <FormField
        id="targetRoleIds"
        label="角色白名单"
        error={errors.targetRoleIds?.message}
        description="逗号分隔的角色 ID；任一角色命中即开启"
      >
        <Input
          id="targetRoleIds"
          placeholder="如 1,2（留空表示不限制）"
          aria-invalid={!!errors.targetRoleIds}
          aria-describedby={
            errors.targetRoleIds ? "targetRoleIds-error" : undefined
          }
          {...form.register("targetRoleIds")}
        />
      </FormField>
    </div>
  );
}
