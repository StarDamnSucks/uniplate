/**
 * @file 功能开关创建/编辑对话框
 */

import { useEffect } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { toast } from "sonner";

import { CrudFormDialog } from "@/components/crud/crud-form-dialog";
import { useCrudFormDialog } from "@/hooks/use-crud-form-dialog";
import { applyServerFieldError } from "@/lib/form-server-errors";
import {
  createFeatureFlag,
  updateFeatureFlag,
  type SysFeatureFlag,
} from "@/services/feature-flag";

import { FeatureFlagFormFields } from "./feature-flag-form-fields";
import {
  buildFeatureFlagPayload,
  featureFlagFormSchema,
  type FeatureFlagFormValues,
} from "./feature-flag-form-payload";

const DEFAULT_VALUES: FeatureFlagFormValues = {
  flagKey: "",
  description: "",
  enabled: false,
  rolloutPercent: "0",
  targetUserIds: "",
  targetRoleIds: "",
};

interface FeatureFlagFormDialogProps {
  open: boolean;
  action: "create" | "edit" | null;
  selectedFlag: SysFeatureFlag | null;
  onClose: () => void;
  onSuccess: () => void;
}

/** 功能开关创建/编辑对话框 */
export function FeatureFlagFormDialog({
  open,
  action,
  selectedFlag,
  onClose,
  onSuccess,
}: FeatureFlagFormDialogProps) {
  const isEdit = action === "edit";
  const form = useForm<FeatureFlagFormValues>({
    resolver: zodResolver(featureFlagFormSchema),
    defaultValues: DEFAULT_VALUES,
  });
  const { isDirty } = form.formState;

  useEffect(() => {
    if (!open) return;
    form.reset(
      isEdit && selectedFlag
        ? {
            flagKey: selectedFlag.flagKey,
            description: selectedFlag.description,
            enabled: selectedFlag.enabled,
            rolloutPercent: `${selectedFlag.rolloutPercent}`,
            targetUserIds: selectedFlag.targetUserIds.join(", "),
            targetRoleIds: selectedFlag.targetRoleIds.join(", "),
          }
        : DEFAULT_VALUES,
    );
  }, [open, isEdit, selectedFlag, form]);

  const { submitting, handleSubmit } = useCrudFormDialog({
    form,
    onSuccess,
    errorMessage: "保存功能开关失败",
    submit: async (values) => {
      const payload = buildFeatureFlagPayload(values);
      if (isEdit && selectedFlag) {
        await updateFeatureFlag(selectedFlag.id, payload);
        toast.success("功能开关更新成功");
      } else {
        await createFeatureFlag({ flagKey: values.flagKey.trim(), ...payload });
        toast.success("功能开关创建成功");
      }
      return true;
    },
    onError: (_error, message) => {
      applyServerFieldError(form, message, [
        { pattern: /已存在/, field: "flagKey" },
      ]);
    },
  });

  return (
    <CrudFormDialog
      open={open}
      onClose={onClose}
      title={isEdit ? "编辑功能开关" : "新建功能开关"}
      description="开关默认关闭；可配置用户/角色白名单与百分比灰度。"
      onSubmit={handleSubmit}
      submitting={submitting}
      isDirty={isDirty}
      maxWidthClassName="sm:max-w-2xl"
    >
      <FeatureFlagFormFields form={form} isEdit={isEdit} />
    </CrudFormDialog>
  );
}
