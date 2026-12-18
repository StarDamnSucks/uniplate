/**
 * @file 角色表单字段
 */
import type { ReactNode } from "react";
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
import { Textarea } from "@/components/ui/textarea";
import { isAllowed } from "@/lib/permissions";
import { useAuthStore } from "@/stores/auth/auth-provider";
import { PERMISSIONS } from "@/config/permissions";
import { DATA_SCOPE, STATUS } from "@uniplate/contracts/client";

import type { RoleFormValues } from "./role-form-payload";

interface RoleFormFieldsProps {
  form: UseFormReturn<RoleFormValues>;
  isSystemRole: boolean;
  /** 自定义数据权限部门选择区（由父组件按 dataScope 条件传入） */
  deptScope?: ReactNode;
}

/** 角色表单字段区 */
export function RoleFormFields({
  form,
  isSystemRole,
  deptScope,
}: RoleFormFieldsProps) {
  const { errors } = form.formState;
  // L40: 保存按钮在必填项为空时置灰（既有 E2E 契约），
  // 这里常驻提示「为什么点不动」，不依赖提交后才出现的 zod 错误
  const roleNameEmpty = !form.watch("roleName")?.trim();
  const roleKeyEmpty = !form.watch("roleKey")?.trim();
  // 数据权限属于授权操作：无 role:grant 时只读，避免「填完保存才 403」
  const canGrantDataScope = useAuthStore((s) =>
    isAllowed(s.permissions, { permission: PERMISSIONS.systemRoleGrant }),
  );

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <FormField
        id="roleName"
        label="角色名称"
        error={errors.roleName?.message}
        description={
          roleNameEmpty ? (
            <span id="roleName-hint">填写角色名称后才能保存</span>
          ) : undefined
        }
      >
        <Input
          id="roleName"
          placeholder="请输入角色名称"
          disabled={isSystemRole}
          aria-invalid={!!errors.roleName}
          aria-describedby={
            [
              errors.roleName ? "roleName-error" : null,
              roleNameEmpty ? "roleName-hint" : null,
            ]
              .filter(Boolean)
              .join(" ") || undefined
          }
          {...form.register("roleName")}
        />
      </FormField>

      <FormField
        id="roleKey"
        label="权限标识"
        error={errors.roleKey?.message}
        description={
          roleKeyEmpty ? (
            <span id="roleKey-hint">填写权限标识后才能保存</span>
          ) : undefined
        }
      >
        <Input
          id="roleKey"
          placeholder="如 admin、editor"
          disabled={isSystemRole}
          aria-invalid={!!errors.roleKey}
          aria-describedby={
            [
              errors.roleKey ? "roleKey-error" : null,
              roleKeyEmpty ? "roleKey-hint" : null,
            ]
              .filter(Boolean)
              .join(" ") || undefined
          }
          {...form.register("roleKey")}
        />
      </FormField>

      <FormField
        id="roleSort"
        label="角色排序"
        error={errors.roleSort?.message}
      >
        <Input
          id="roleSort"
          type="number"
          min={0}
          placeholder="请输入排序值"
          aria-invalid={!!errors.roleSort}
          aria-describedby={errors.roleSort ? "roleSort-error" : undefined}
          {...form.register("roleSort")}
        />
      </FormField>

      <FormField
        id="dataScope"
        label="数据权限"
        error={errors.dataScope?.message}
      >
        <Controller
          control={form.control}
          name="dataScope"
          render={({ field }) => (
            <>
              <Select
                value={field.value}
                onValueChange={field.onChange}
                disabled={isSystemRole || !canGrantDataScope}
              >
                <SelectTrigger id="dataScope">
                  <SelectValue placeholder="请选择数据权限" />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value={String(DATA_SCOPE.ALL)}>
                      全部数据
                    </SelectItem>
                    <SelectItem value={String(DATA_SCOPE.CUSTOM)}>
                      自定义数据
                    </SelectItem>
                    <SelectItem value={String(DATA_SCOPE.DEPT)}>
                      本部门数据
                    </SelectItem>
                    <SelectItem value={String(DATA_SCOPE.DEPT_AND_CHILD)}>
                      本部门及以下
                    </SelectItem>
                    <SelectItem value={String(DATA_SCOPE.SELF)}>
                      仅本人数据
                    </SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
              {!canGrantDataScope && (
                <p className="text-muted-foreground text-xs">
                  修改数据权限需要 system:role:grant 权限
                </p>
              )}
            </>
          )}
        />
      </FormField>

      {deptScope}

      <FormField id="status" label="状态" error={errors.status?.message}>
        <Controller
          control={form.control}
          name="status"
          render={({ field }) => (
            <Select
              value={field.value}
              onValueChange={field.onChange}
              disabled={isSystemRole}
            >
              <SelectTrigger id="status">
                <SelectValue placeholder="请选择状态" />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value={String(STATUS.ENABLED)}>正常</SelectItem>
                  <SelectItem value={String(STATUS.DISABLED)}>停用</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          )}
        />
      </FormField>

      <FormField
        id="remark"
        label="备注"
        errorId="roleRemark-error"
        error={errors.remark?.message}
        className="sm:col-span-2"
      >
        <Textarea
          id="remark"
          placeholder="请输入备注信息"
          rows={3}
          maxLength={512}
          aria-invalid={!!errors.remark}
          aria-describedby={errors.remark ? "roleRemark-error" : undefined}
          {...form.register("remark")}
        />
      </FormField>
    </div>
  );
}
