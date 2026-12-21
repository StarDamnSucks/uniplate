import { useEffect, useMemo } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { Controller, useForm } from "react-hook-form";
import { toast } from "sonner";

import { parseMenuMeta } from "@/lib/menu-meta";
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
import { Textarea } from "@/components/ui/textarea";
import { createMenu, updateMenu, type SysMenu } from "@/services/menu";
import { useCrudFormDialog } from "@/hooks/use-crud-form-dialog";
import { applyServerFieldError } from "@/lib/form-server-errors";

import { MenuIconPicker } from "./menu-icon-picker";

import { collectSubtreeIds, findTreeNode } from "@/lib/tree";

import { MENU_TREE_ACCESSORS, buildMenuParentOptions } from "./menu-form-utils";

import {
  buildMenuPayload,
  createMenuFormSchema,
  type MenuFormValues,
} from "./menu-form-payload";
import { MENU_TYPE, STATUS } from "@uniplate/contracts/client";

const DEFAULT_VALUES: MenuFormValues = {
  menuName: "",
  menuType: String(MENU_TYPE.MENU),
  parentId: "0",
  routerName: "",
  path: "",
  permission: "",
  icon: "",
  orderNum: "0",
  status: String(STATUS.ENABLED),
  remark: "",
};

interface MenuFormDialogProps {
  open: boolean;
  action: "create" | "edit" | null;
  selectedMenu: SysMenu | null;
  /** 全部菜单（用于父级菜单下拉选项） */
  allMenus: SysMenu[];
  /** 创建子菜单时的父级 ID（仅在创建子菜单时使用） */
  createSubParentId?: string | undefined;
  onClose: () => void;
  onSuccess: () => void;
}

/**
 * 菜单创建/编辑对话框
 *
 * 表单使用 react-hook-form + zod 管理状态与校验；
 * 图标选择器保留 Popover + 本地搜索过滤。
 */
export function MenuFormDialog({
  open,
  action,
  selectedMenu,
  allMenus,
  createSubParentId,
  onClose,
  onSuccess,
}: MenuFormDialogProps) {
  const isEdit = action === "edit";

  const formSchema = useMemo(
    () => createMenuFormSchema(isEdit ? selectedMenu?.metaInfo : null),
    [isEdit, selectedMenu],
  );

  const form = useForm<MenuFormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: DEFAULT_VALUES,
  });

  const { errors, isDirty } = form.formState;

  useEffect(() => {
    if (!open) return;

    if (isEdit && selectedMenu) {
      const meta = parseMenuMeta(selectedMenu.metaInfo);
      const menuIcon = typeof meta["icon"] === "string" ? meta["icon"] : "";

      form.reset({
        menuName: selectedMenu.menuName ?? "",
        menuType: `${selectedMenu.menuType ?? MENU_TYPE.MENU}`,
        parentId: `${selectedMenu.parentId ?? 0}`,
        routerName: selectedMenu.routerName ?? "",
        path: selectedMenu.path ?? "",
        permission: selectedMenu.permission ?? "",
        icon: menuIcon,
        orderNum: `${selectedMenu.orderNum ?? 0}`,
        status: `${selectedMenu.status ?? STATUS.ENABLED}`,
        remark: selectedMenu.remark ?? "",
      });
    } else if (createSubParentId) {
      form.reset({ ...DEFAULT_VALUES, parentId: createSubParentId });
    } else {
      form.reset(DEFAULT_VALUES);
    }
  }, [open, isEdit, selectedMenu, createSubParentId, form]);

  const parentOptions = useMemo(() => {
    const options: { id: string; label: string; level: number }[] = [
      { id: "0", label: "根菜单", level: 0 },
    ];
    if (isEdit && selectedMenu) {
      const target =
        findTreeNode(allMenus, selectedMenu.menuId, MENU_TREE_ACCESSORS) ??
        selectedMenu;
      const blockedIds = new Set(
        collectSubtreeIds(target, MENU_TREE_ACCESSORS),
      );
      options.push(...buildMenuParentOptions(allMenus, blockedIds));
    } else {
      options.push(...buildMenuParentOptions(allMenus));
    }
    return options;
  }, [isEdit, selectedMenu, allMenus]);

  const { submitting, handleSubmit } = useCrudFormDialog({
    form,
    onSuccess,
    errorMessage: "保存菜单失败",
    submit: async (values, { idempotencyKey }) => {
      const payload = buildMenuPayload(values, {
        baseMetaInfo: isEdit ? selectedMenu?.metaInfo : null,
      });

      if (isEdit && selectedMenu) {
        await updateMenu(selectedMenu.menuId, payload);
        toast.success("菜单更新成功");
      } else {
        await createMenu(payload, idempotencyKey);
        toast.success("菜单创建成功");
      }
    },
    onError: (_error, message) => {
      applyServerFieldError(form, message, [
        { pattern: /权限标识已存在/, field: "permission" },
        { pattern: /父菜单/, field: "parentId" },
        { pattern: /子菜单/, field: "parentId" },
        { pattern: /菜单名称已存在/, field: "menuName" },
      ]);
    },
  });

  return (
    <CrudFormDialog
      open={open}
      onClose={onClose}
      title={isEdit ? "编辑菜单" : "新建菜单"}
      description="填写菜单基础信息后保存，子菜单可以通过父级菜单快速关联。"
      onSubmit={handleSubmit}
      submitting={submitting}
      isDirty={isDirty}
      maxWidthClassName="sm:max-w-2xl"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField
          id="menuName"
          label="菜单名称"
          error={errors.menuName?.message}
        >
          <Input
            id="menuName"
            placeholder="请输入菜单名称"
            aria-invalid={!!errors.menuName}
            aria-describedby={errors.menuName ? "menuName-error" : undefined}
            {...form.register("menuName")}
          />
        </FormField>

        <FormField id="menuType" label="菜单类型">
          <Controller
            control={form.control}
            name="menuType"
            render={({ field }) => (
              <Select value={field.value} onValueChange={field.onChange}>
                <SelectTrigger id="menuType">
                  <SelectValue placeholder="请选择菜单类型" />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="0">目录</SelectItem>
                    <SelectItem value="1">菜单</SelectItem>
                    <SelectItem value="2">按钮</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            )}
          />
        </FormField>

        <FormField id="menu-icon" label="菜单图标" error={errors.icon?.message}>
          <MenuIconPicker
            id="menu-icon"
            value={form.watch("icon")}
            onChange={(value) =>
              form.setValue("icon", value, { shouldDirty: true })
            }
          />
        </FormField>

        <FormField
          id="routerName"
          label="路由名称"
          error={errors.routerName?.message}
        >
          <Input
            id="routerName"
            placeholder="用于命名路由"
            maxLength={255}
            aria-invalid={!!errors.routerName}
            aria-describedby={
              errors.routerName ? "routerName-error" : undefined
            }
            {...form.register("routerName")}
          />
        </FormField>

        <FormField id="parentId" label="父级菜单">
          <Controller
            control={form.control}
            name="parentId"
            render={({ field }) => (
              <Select value={field.value} onValueChange={field.onChange}>
                <SelectTrigger id="parentId">
                  <SelectValue placeholder="请选择父级菜单" />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {parentOptions.map((option) => (
                      <SelectItem key={option.id} value={`${option.id}`}>
                        <span style={treeIndentStyle(option.level)}>
                          {option.label}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            )}
          />
        </FormField>

        <FormField id="path" label="路径" error={errors.path?.message}>
          <Input
            id="path"
            placeholder="请输入路由路径"
            maxLength={255}
            aria-invalid={!!errors.path}
            aria-describedby={errors.path ? "path-error" : undefined}
            {...form.register("path")}
          />
        </FormField>

        <FormField
          id="permission"
          label="权限标识"
          error={errors.permission?.message}
        >
          <Input
            id="permission"
            placeholder="如 system:menu:add"
            maxLength={128}
            aria-invalid={!!errors.permission}
            aria-describedby={
              errors.permission ? "permission-error" : undefined
            }
            {...form.register("permission")}
          />
        </FormField>

        <FormField id="orderNum" label="排序" error={errors.orderNum?.message}>
          <Input
            id="orderNum"
            type="number"
            min={0}
            placeholder="请输入排序值"
            aria-invalid={!!errors.orderNum}
            aria-describedby={errors.orderNum ? "orderNum-error" : undefined}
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

        <FormField
          id="remark"
          label="备注"
          errorId="menuRemark-error"
          error={errors.remark?.message}
          className="sm:col-span-2"
        >
          <Textarea
            id="remark"
            placeholder="请输入备注信息"
            maxLength={256}
            aria-invalid={!!errors.remark}
            aria-describedby={errors.remark ? "menuRemark-error" : undefined}
            {...form.register("remark")}
          />
        </FormField>
      </div>
    </CrudFormDialog>
  );
}
