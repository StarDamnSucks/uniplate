import { useEffect, useMemo, useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { CrudFormDialog } from "@/components/crud/crud-form-dialog";
import { Separator } from "@/components/ui/separator";
import { useAuthStore } from "@/stores/auth/auth-provider";
import { PERMISSIONS } from "@/config/permissions";
import { useCrudFormDialog } from "@/hooks/use-crud-form-dialog";
import { applyServerFieldError } from "@/lib/form-server-errors";
import { STATUS } from "@uniplate/contracts/client";
import { getErrorMessage } from "@/lib/api-error";
import {
  createUser,
  resetUserPassword,
  updateUser,
  type SysUser,
} from "@/services/user";
import {
  buildCreateUserPayload,
  buildUpdateUserPayload,
  type UserFormValues,
} from "./user-form-payload";
import { createUserSchema } from "./user-form-schema";
import { UserFormFields } from "./users-form-fields";
import { useUserFormOptions } from "./use-user-form-options";

const DEFAULT_VALUES: UserFormValues = {
  username: "",
  nickname: "",
  password: "",
  email: "",
  phoneNumber: "",
  status: String(STATUS.ENABLED),
  deptId: "",
  roleIds: [],
};

interface UsersFormDialogProps {
  open: boolean;
  action: "create" | "edit" | null;
  selectedUser: SysUser | null;
  onClose: () => void;
  onSuccess: () => void;
}

/**
 * 用户创建/编辑对话框
 *
 * 表单使用 react-hook-form + zod 管理状态与校验。
 */
export function UsersFormDialog({
  open,
  action,
  selectedUser,
  onClose,
  onSuccess,
}: UsersFormDialogProps) {
  const isEdit = action === "edit";
  const currentUserId = useAuthStore((s) => s.user?.id);
  const isAdmin = useAuthStore((s) => s.user?.isAdmin ?? false);
  const currentRoles = useAuthStore((s) => s.user?.roles);
  const canResetPassword = useAuthStore((s) =>
    s.hasPermission(PERMISSIONS.systemUserReset),
  );
  const isSelf = isEdit && selectedUser?.id === currentUserId;

  const {
    deptOptions,
    roleOptions,
    optionsError,
    optionsLoading,
    retryOptions,
  } = useUserFormOptions(open, { isAdmin, currentRoles });

  const schema = useMemo(() => createUserSchema(isEdit), [isEdit]);
  const form = useForm<UserFormValues>({
    resolver: zodResolver(schema),
    defaultValues: DEFAULT_VALUES,
  });

  const { isDirty } = form.formState;
  // 已停用角色不会出现在 options 中，用用户详情里的角色名兜底展示
  const selectedUserRoleNames = useMemo(
    () =>
      new Map(
        (selectedUser?.roles ?? []).map((role) => [role.roleId, role.roleName]),
      ),
    [selectedUser],
  );

  // 打开时重置表单
  useEffect(() => {
    if (!open) return;
    form.reset(
      isEdit && selectedUser
        ? {
            username: selectedUser.username ?? "",
            nickname: selectedUser.nickname ?? "",
            password: "",
            email: selectedUser.email ?? "",
            phoneNumber: selectedUser.phoneNumber ?? "",
            status: `${selectedUser.status ?? STATUS.ENABLED}`,
            deptId: selectedUser.deptId != null ? `${selectedUser.deptId}` : "",
            roleIds: selectedUser.roleIds ?? [],
          }
        : DEFAULT_VALUES,
    );
  }, [open, isEdit, selectedUser, form]);

  const { submitting, handleSubmit } = useCrudFormDialog({
    form,
    onSuccess,
    errorMessage: "保存用户失败",
    submit: async (values, { idempotencyKey }) => {
      if (isEdit && selectedUser) {
        const newPassword = values.password;
        await updateUser(
          selectedUser.id,
          buildUpdateUserPayload(values, selectedUser),
        );
        // 密码重置需要 system:user:reset，走独立接口而不是更新接口
        if (newPassword) {
          try {
            await resetUserPassword(selectedUser.id, {
              password: newPassword,
            });
          } catch (error) {
            // 资料已保存，不能把整体当成失败；返回 false 保持弹窗打开，
            // 避免密码输入丢失，并明确告知用户哪一步没成功。
            toast.error(
              `用户信息已保存，密码重置失败：${getErrorMessage(
                error,
                "未知错误",
              )}`,
            );
            return false;
          }
        }
        toast.success(
          newPassword ? "用户信息已更新，密码已重置" : "用户更新成功",
        );
      } else {
        await createUser(buildCreateUserPayload(values), idempotencyKey);
        toast.success("用户创建成功");
      }
      return true;
    },
    onError: (_error, message) => {
      applyServerFieldError(form, message, [
        { pattern: /用户名已存在/, field: "username" },
        { pattern: /角色分配冲突/, field: "roleIds" },
        { pattern: /部分角色不存在/, field: "roleIds" },
        { pattern: /不能授予自己未拥有的角色/, field: "roleIds" },
        { pattern: /部门(不存在|已停用)/, field: "deptId" },
      ]);
    },
  });

  // L46: 编辑时填写密码等于重置密码（强制下线 + 下次登录改密），先二次确认
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);

  const handleSaveClick = async (event: React.FormEvent<HTMLFormElement>) => {
    // 必须阻止原生提交：否则 handleSaveClick 返回后表单会真正提交并刷新页面
    event.preventDefault();
    const valid = await form.trigger();
    if (!valid) return;
    if (isEdit && form.getValues("password")) {
      setResetConfirmOpen(true);
      return;
    }
    void handleSubmit();
  };

  return (
    <>
      <CrudFormDialog
        open={open}
        onClose={onClose}
        isDirty={isDirty}
        title={isEdit ? "编辑用户" : "新建用户"}
        description={
          isEdit ? "修改用户账号信息。" : "填写用户信息后保存，用户名需唯一。"
        }
        onSubmit={handleSaveClick}
        submitting={submitting}
        footerClassName="sticky bottom-0 z-10"
      >
        <UserFormFields
          form={form}
          isEdit={isEdit}
          isSelf={isSelf}
          canResetPassword={canResetPassword}
          deptOptions={deptOptions}
          roleOptions={roleOptions}
          roleNames={selectedUserRoleNames}
          optionsLoading={optionsLoading}
        />

        <Separator className="my-4" />

        {optionsError && (
          <div
            role="alert"
            className="mb-3 flex flex-wrap items-center gap-2 text-destructive text-xs"
          >
            <span>部门或角色选项加载失败，可重试；不影响保存其他字段。</span>
            <Button
              type="button"
              variant="link"
              size="sm"
              className="h-auto p-0 text-xs"
              onClick={retryOptions}
            >
              重新加载选项
            </Button>
          </div>
        )}
      </CrudFormDialog>

      <AlertDialog
        open={resetConfirmOpen}
        onOpenChange={(next) => setResetConfirmOpen(next)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认重置密码？</AlertDialogTitle>
            <AlertDialogDescription>
              保存后将立即重置该用户密码：当前登录状态会被清除（强制下线），
              下次登录必须修改密码。此操作不可撤销。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setResetConfirmOpen(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              onClick={() => {
                setResetConfirmOpen(false);
                void handleSubmit();
              }}
            >
              确认重置并保存
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
