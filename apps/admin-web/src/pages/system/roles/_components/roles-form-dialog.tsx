import { useEffect } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { toast } from "sonner";

import { CrudFormDialog } from "@/components/crud/crud-form-dialog";
import { useCrudFormDialog } from "@/hooks/use-crud-form-dialog";
import { applyServerFieldError } from "@/lib/form-server-errors";
import {
  assignRoleDepts,
  createRole,
  updateRole,
  type SysRole,
} from "@/services/role";

import {
  buildRolePayload,
  roleFormSchema,
  type RoleFormValues,
} from "./role-form-payload";
import { RoleDeptScope } from "./role-dept-scope";
import { RoleFormFields } from "./role-form-fields";
import { useRoleDeptScope } from "./use-role-dept-scope";
import { DATA_SCOPE, STATUS } from "@uniplate/contracts/client";
import { parseDataScope, parseStatus } from "@/lib/enum-values";

/** 判断两个部门 ID 集合内容是否一致 */
function sameIdSets(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) {
    if (!b.has(id)) return false;
  }
  return true;
}

const DEFAULT_VALUES: RoleFormValues = {
  roleName: "",
  roleKey: "",
  roleSort: "0",
  dataScope: String(DATA_SCOPE.SELF),
  status: String(STATUS.ENABLED),
  remark: "",
};

interface RolesFormDialogProps {
  open: boolean;
  action: "create" | "edit" | null;
  selectedRole: SysRole | null;
  onClose: () => void;
  onSuccess: () => void;
}

/**
 * 角色创建/编辑对话框
 *
 * 表单使用 react-hook-form + zod 管理状态与校验。
 */
export function RolesFormDialog({
  open,
  action,
  selectedRole,
  onClose,
  onSuccess,
}: RolesFormDialogProps) {
  const isEdit = action === "edit";
  const isSystemRole = isEdit && selectedRole?.isSystem === true;

  const form = useForm<RoleFormValues>({
    resolver: zodResolver(roleFormSchema),
    defaultValues: DEFAULT_VALUES,
  });

  const { isDirty } = form.formState;
  const roleName = form.watch("roleName");
  const roleKey = form.watch("roleKey");
  const dataScope = form.watch("dataScope");

  const {
    deptTree,
    selectedDeptIds,
    initialDeptIds,
    toggleDept,
    clearSelectedDepts,
    loading: deptsLoading,
    error: deptsFailure,
    retry: retryDepts,
  } = useRoleDeptScope({ open, isEdit, selectedRole, dataScope });

  // 自定义部门选择不在 RHF 内，必须单独计入 dirty，否则关闭弹窗会静默丢失授权改动
  const deptSelectionDirty =
    dataScope === String(DATA_SCOPE.CUSTOM) &&
    !sameIdSets(selectedDeptIds, initialDeptIds);

  useEffect(() => {
    if (!open) return;
    form.reset(
      isEdit && selectedRole
        ? {
            roleName: selectedRole.roleName ?? "",
            roleKey: selectedRole.roleKey ?? "",
            roleSort: `${selectedRole.roleSort ?? 0}`,
            dataScope: `${selectedRole.dataScope ?? DATA_SCOPE.SELF}`,
            status: `${selectedRole.status ?? STATUS.ENABLED}`,
            remark: selectedRole.remark ?? "",
          }
        : DEFAULT_VALUES,
    );
    // 新建角色时清空上一个角色遗留的自定义部门勾选
    if (!isEdit || !selectedRole) {
      clearSelectedDepts();
    }
  }, [open, isEdit, selectedRole, form, clearSelectedDepts]);

  const { submitting, handleSubmit } = useCrudFormDialog({
    form,
    onSuccess,
    errorMessage: "保存角色失败",
    submit: async (values, { idempotencyKey }) => {
      const isCustomScope =
        parseDataScope(values.dataScope) === DATA_SCOPE.CUSTOM;
      if (isCustomScope && selectedDeptIds.size === 0) {
        toast.error("请选择自定义数据权限部门");
        return false;
      }

      const payload = buildRolePayload(values, { isSystemRole });
      const deptIds = Array.from(selectedDeptIds);

      if (isEdit && selectedRole) {
        await updateRole(selectedRole.id, payload);
        // 仅在自定义部门实际变化时调用授权接口，避免 role:edit 用户
        // 编辑角色名称时被 system:role:grant 拦截。
        if (isCustomScope && !sameIdSets(initialDeptIds, selectedDeptIds)) {
          await assignRoleDepts(selectedRole.id, deptIds);
        }
      } else {
        await createRole(
          {
            ...payload,
            roleName: values.roleName.trim(),
            roleKey: values.roleKey.trim(),
            dataScope: parseDataScope(values.dataScope),
            status: parseStatus(values.status),
            // 创建与部门授权在同一事务内完成，避免第二步失败留下零部门角色
            ...(isCustomScope ? { deptIds } : {}),
          },
          idempotencyKey,
        );
      }

      toast.success(isEdit ? "角色更新成功" : "角色创建成功");
      return true;
    },
    onError: (_error, message) => {
      applyServerFieldError(form, message, [
        { pattern: /角色标识已存在|修改权限标识/, field: "roleKey" },
        { pattern: /修改名称/, field: "roleName" },
        { pattern: /数据权限/, field: "dataScope" },
        { pattern: /部门不存在/, field: "dataScope" },
        { pattern: /停用/, field: "status" },
      ]);
    },
  });

  // 空值禁用保存是既有 E2E 契约（role-crud-advanced 断言按钮 disabled），
  // 暂不改为「提交时由 zod 提示」，避免破坏既有交互约定。
  const submitDisabled =
    !roleName.trim() ||
    !roleKey.trim() ||
    (dataScope === String(DATA_SCOPE.CUSTOM) && (deptsLoading || deptsFailure));

  return (
    <CrudFormDialog
      open={open}
      onClose={onClose}
      title={isEdit ? "编辑角色" : "新建角色"}
      description="填写角色基础信息后保存，权限标识需要保持唯一。"
      onSubmit={handleSubmit}
      submitting={submitting}
      submitDisabled={submitDisabled}
      isDirty={isDirty || deptSelectionDirty}
      maxWidthClassName="sm:max-w-2xl"
    >
      <RoleFormFields
        form={form}
        isSystemRole={isSystemRole}
        deptScope={
          dataScope === String(DATA_SCOPE.CUSTOM) ? (
            <RoleDeptScope
              deptTree={deptTree}
              selectedDeptIds={selectedDeptIds}
              loading={deptsLoading}
              error={deptsFailure}
              onToggle={toggleDept}
              onRetry={retryDepts}
            />
          ) : null
        }
      />
    </CrudFormDialog>
  );
}
