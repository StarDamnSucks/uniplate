import { useEffect, useMemo } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { Controller, useForm } from "react-hook-form";
import { toast } from "sonner";

import { treeIndentStyle } from "@/lib/tree";
import { CrudFormDialog } from "@/components/crud/crud-form-dialog";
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
import { createDept, updateDept, type SysDept } from "@/services/dept";
import { useCrudFormDialog } from "@/hooks/use-crud-form-dialog";
import { applyServerFieldError } from "@/lib/form-server-errors";
import { STATUS } from "@uniplate/contracts/client";

import {
  collectDeptSubtreeIds,
  findDeptById,
  flattenDepts,
} from "./dept-form-utils";

import {
  buildDeptPayload,
  deptFormSchema,
  type DeptFormValues,
} from "./dept-form-payload";

const DEFAULT_VALUES: DeptFormValues = {
  deptName: "",
  parentId: "0",
  orderNum: "0",
  leader: "",
  phone: "",
  email: "",
  status: String(STATUS.ENABLED),
};

interface DeptFormDialogProps {
  open: boolean;
  action: "create" | "edit" | null;
  selectedDept: SysDept | null;
  /** 新建子部门时默认选中的上级部门 ID */
  defaultParentId?: string | undefined;
  /** 全部部门（用于上级部门下拉选项） */
  allDepts: SysDept[];
  onClose: () => void;
  onSuccess: () => void;
}

/**
 * 部门创建/编辑对话框
 *
 * 表单使用 react-hook-form + zod 管理状态与校验。
 */
export function DeptFormDialog({
  open,
  action,
  selectedDept,
  defaultParentId,
  allDepts,
  onClose,
  onSuccess,
}: DeptFormDialogProps) {
  const isEdit = action === "edit";

  const form = useForm<DeptFormValues>({
    resolver: zodResolver(deptFormSchema),
    defaultValues: DEFAULT_VALUES,
  });

  const { errors, isDirty } = form.formState;
  const deptOptions = useMemo(() => flattenDepts(allDepts), [allDepts]);

  // 编辑时禁止把父级设为自身或自己的后代，避免形成环
  const excludedIds = useMemo(() => {
    if (!isEdit || !selectedDept) return new Set<string>();
    const target = findDeptById(allDepts, selectedDept.id) ?? selectedDept;
    return new Set(collectDeptSubtreeIds(target));
  }, [allDepts, isEdit, selectedDept]);

  useEffect(() => {
    if (!open) return;
    form.reset(
      isEdit && selectedDept
        ? {
            deptName: selectedDept.deptName ?? "",
            parentId:
              selectedDept.parentId != null ? `${selectedDept.parentId}` : "0",
            orderNum: `${selectedDept.orderNum ?? 0}`,
            leader: selectedDept.leader ?? "",
            phone: selectedDept.phone ?? "",
            email: selectedDept.email ?? "",
            status: `${selectedDept.status ?? STATUS.ENABLED}`,
          }
        : { ...DEFAULT_VALUES, parentId: defaultParentId ?? "0" },
    );
  }, [open, isEdit, selectedDept, defaultParentId, form]);

  const { submitting, handleSubmit } = useCrudFormDialog({
    form,
    onSuccess,
    errorMessage: "保存部门失败",
    submit: async (values, { idempotencyKey }) => {
      const payload = buildDeptPayload(values);

      if (isEdit && selectedDept) {
        await updateDept(selectedDept.id, payload);
        toast.success("部门更新成功");
      } else {
        await createDept(payload, idempotencyKey);
        toast.success("部门创建成功");
      }
    },
    onError: (_error, message) => {
      applyServerFieldError(form, message, [
        { pattern: /部门名称已存在/, field: "deptName" },
        { pattern: /父部门/, field: "parentId" },
        { pattern: /子部门/, field: "parentId" },
      ]);
    },
  });

  return (
    <CrudFormDialog
      open={open}
      onClose={onClose}
      title={isEdit ? "编辑部门" : "新建部门"}
      description={isEdit ? "修改部门信息。" : "填写部门信息后保存。"}
      onSubmit={handleSubmit}
      submitting={submitting}
      isDirty={isDirty}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField
          id="deptName"
          label="部门名称"
          error={errors.deptName?.message}
        >
          <Input
            id="deptName"
            placeholder="请输入部门名称"
            aria-invalid={!!errors.deptName}
            aria-describedby={errors.deptName ? "deptName-error" : undefined}
            {...form.register("deptName")}
          />
        </FormField>

        <FormField id="parentId" label="上级部门">
          <Controller
            control={form.control}
            name="parentId"
            render={({ field }) => (
              <Select value={field.value} onValueChange={field.onChange}>
                <SelectTrigger id="parentId">
                  <SelectValue placeholder="请选择上级部门" />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="0">无（顶级部门）</SelectItem>
                    {deptOptions
                      .filter((d) => !excludedIds.has(d.id))
                      .map((dept) => (
                        <SelectItem key={dept.id} value={`${dept.id}`}>
                          <span style={treeIndentStyle(dept.level)}>
                            {dept.label}
                          </span>
                        </SelectItem>
                      ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            )}
          />
        </FormField>

        <FormField
          id="orderNum"
          label="显示排序"
          errorId="deptOrderNum-error"
          error={errors.orderNum?.message}
        >
          <Input
            id="orderNum"
            type="number"
            min={0}
            placeholder="0"
            aria-invalid={!!errors.orderNum}
            aria-describedby={
              errors.orderNum ? "deptOrderNum-error" : undefined
            }
            {...form.register("orderNum")}
          />
        </FormField>

        <FormField id="status" label="状态">
          <Controller
            control={form.control}
            name="status"
            render={({ field }) => (
              <Select value={field.value} onValueChange={field.onChange}>
                <SelectTrigger id="status">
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

        <FormField id="leader" label="负责人" error={errors.leader?.message}>
          <Input
            id="leader"
            placeholder="请输入负责人"
            maxLength={64}
            aria-invalid={!!errors.leader}
            aria-describedby={errors.leader ? "leader-error" : undefined}
            {...form.register("leader")}
          />
        </FormField>

        <FormField id="phone" label="联系电话" error={errors.phone?.message}>
          <Input
            id="phone"
            placeholder="请输入联系电话"
            maxLength={18}
            aria-invalid={!!errors.phone}
            aria-describedby={errors.phone ? "phone-error" : undefined}
            {...form.register("phone")}
          />
        </FormField>

        <FormField
          id="email"
          label="邮箱"
          errorId="deptEmail-error"
          error={errors.email?.message}
          className="sm:col-span-2"
        >
          <Input
            id="email"
            type="email"
            placeholder="dept@example.com"
            aria-invalid={!!errors.email}
            aria-describedby={errors.email ? "deptEmail-error" : undefined}
            {...form.register("email")}
          />
        </FormField>
      </div>
    </CrudFormDialog>
  );
}
