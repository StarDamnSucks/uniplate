/**
 * @file 用户表单字段
 */
import { Controller, type UseFormReturn } from "react-hook-form";

import { FormField } from "@/components/forms/form-field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { SysRole } from "@/services/role";

import type { UserFormValues } from "./user-form-payload";
import type { DeptOption } from "./use-user-form-options";
import { UserRoleSelect } from "./users-role-select";

interface UserFormFieldsProps {
  form: UseFormReturn<UserFormValues>;
  isEdit: boolean;
  isSelf: boolean;
  /** 编辑模式下是否显示密码重置字段（需要 system:user:reset） */
  canResetPassword: boolean;
  deptOptions: DeptOption[];
  roleOptions: SysRole[];
  roleNames: Map<string, string>;
  /** 部门/角色选项加载中（L39：加载期禁用控件，避免误以为「无选项」） */
  optionsLoading: boolean;
}

/** 用户表单字段区 */
export function UserFormFields({
  form,
  isEdit,
  isSelf,
  canResetPassword,
  deptOptions,
  roleOptions,
  roleNames,
  optionsLoading,
}: UserFormFieldsProps) {
  const { errors } = form.formState;
  const selectedRoleIds = form.watch("roleIds");

  const toggleRole = (roleId: string) => {
    const next = selectedRoleIds.includes(roleId)
      ? selectedRoleIds.filter((id) => id !== roleId)
      : [...selectedRoleIds, roleId];
    form.setValue("roleIds", next, {
      shouldDirty: true,
      shouldValidate: true,
    });
  };

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {/* 用户名 */}
      <FormField
        id="create-username"
        label="用户名"
        required
        error={errors.username?.message}
        description={
          isEdit ? (
            <span id="create-username-hint">
              用户名用于登录，修改后需使用新用户名登录。
            </span>
          ) : undefined
        }
      >
        <Input
          id="create-username"
          placeholder="请输入用户名"
          autoComplete="username"
          required
          aria-required="true"
          aria-invalid={!!errors.username}
          aria-describedby={
            [
              errors.username ? "create-username-error" : null,
              isEdit ? "create-username-hint" : null,
            ]
              .filter(Boolean)
              .join(" ") || undefined
          }
          {...form.register("username")}
        />
      </FormField>

      {/* 昵称 */}
      <FormField
        id="create-nickname"
        label="昵称"
        required
        error={errors.nickname?.message}
      >
        <Input
          id="create-nickname"
          placeholder="请输入昵称"
          autoComplete="nickname"
          required
          aria-required="true"
          aria-invalid={!!errors.nickname}
          aria-describedby={
            errors.nickname ? "create-nickname-error" : undefined
          }
          {...form.register("nickname")}
        />
      </FormField>

      {/* 密码：编辑自己时请走 /auth/change-password；编辑他人需要 system:user:reset */}
      {!isSelf && (!isEdit || canResetPassword) && (
        <FormField
          id="create-password"
          label={isEdit ? "重置密码（留空不修改）" : "密码"}
          required={!isEdit}
          error={errors.password?.message}
          description={
            isEdit ? (
              <span id="create-password-hint">
                填写后保存会重置密码：该用户将被强制下线，下次登录必须修改密码。
              </span>
            ) : undefined
          }
        >
          <Input
            id="create-password"
            type="password"
            placeholder={isEdit ? "留空则不修改" : "至少8位，含字母和数字"}
            autoComplete="new-password"
            required={!isEdit}
            aria-required={!isEdit}
            aria-invalid={!!errors.password}
            aria-describedby={
              [
                errors.password ? "create-password-error" : null,
                isEdit ? "create-password-hint" : null,
              ]
                .filter(Boolean)
                .join(" ") || undefined
            }
            {...form.register("password")}
          />
        </FormField>
      )}

      {/* 邮箱 */}
      <FormField id="create-email" label="邮箱" error={errors.email?.message}>
        <Input
          id="create-email"
          type="email"
          placeholder="user@example.com"
          autoComplete="email"
          aria-invalid={!!errors.email}
          aria-describedby={errors.email ? "create-email-error" : undefined}
          {...form.register("email")}
        />
      </FormField>

      {/* 手机号 */}
      <FormField
        id="create-phone"
        label="手机号"
        error={errors.phoneNumber?.message}
      >
        <Input
          id="create-phone"
          placeholder="请输入手机号"
          autoComplete="tel"
          aria-invalid={!!errors.phoneNumber}
          aria-describedby={
            errors.phoneNumber ? "create-phone-error" : undefined
          }
          {...form.register("phoneNumber")}
        />
      </FormField>

      {/* 状态 */}
      <FormField id="create-status" label="状态">
        <Controller
          control={form.control}
          name="status"
          render={({ field }) => (
            <Select
              value={field.value}
              onValueChange={field.onChange}
              disabled={isSelf}
            >
              <SelectTrigger id="create-status" disabled={isSelf}>
                <SelectValue placeholder="请选择状态" />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="1">正常</SelectItem>
                  <SelectItem value="0">停用</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          )}
        />
      </FormField>

      {/* 部门 */}
      <FormField id="create-dept" label="部门" error={errors.deptId?.message}>
        <Controller
          control={form.control}
          name="deptId"
          render={({ field }) => (
            <Select
              value={field.value || "none"}
              onValueChange={(value) =>
                field.onChange(value === "none" ? "" : value)
              }
              disabled={isSelf || optionsLoading}
            >
              <SelectTrigger
                id="create-dept"
                aria-label="部门"
                aria-busy={optionsLoading}
                disabled={isSelf || optionsLoading}
              >
                <SelectValue
                  placeholder={optionsLoading ? "加载中…" : "请选择部门"}
                />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="none">无部门</SelectItem>
                  {deptOptions.map((dept) => (
                    <SelectItem key={dept.id} value={`${dept.id}`}>
                      {dept.name}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          )}
        />
      </FormField>

      <UserRoleSelect
        roleOptions={roleOptions}
        selectedRoleIds={selectedRoleIds}
        roleNames={roleNames}
        disabled={isSelf}
        loading={optionsLoading}
        error={errors.roleIds?.message}
        onToggle={toggleRole}
      />
    </div>
  );
}
