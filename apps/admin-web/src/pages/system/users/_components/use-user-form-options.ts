/**
 * @file 用户表单部门/角色选项加载
 */
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

import { flattenTree } from "@/lib/tree";
import { DEPT_OPTION_TREE_ACCESSORS } from "@/lib/tree-accessors";
import { getDeptOptions, type SysDeptOption } from "@/services/dept";
import { getRoleOptions, type SysRole } from "@/services/role";

/** 部门下拉选项 */
export interface DeptOption {
  id: string;
  name: string;
}

/** 用户表单选项加载 Hook */
export function useUserFormOptions(
  open: boolean,
  options?: {
    isAdmin?: boolean | undefined;
    currentRoles?: string[] | undefined;
  },
) {
  const isAdmin = options?.isAdmin ?? false;
  const currentRoles = options?.currentRoles;
  const [retry, setRetry] = useState(0);
  const [deptOptions, setDeptOptions] = useState<DeptOption[]>([]);
  const [roleOptions, setRoleOptions] = useState<SysRole[]>([]);
  const [optionsError, setOptionsError] = useState(false);
  const [optionsLoading, setOptionsLoading] = useState(false);

  useEffect(() => {
    if (!open) return;

    const controller = new AbortController();
    setOptionsError(false);
    setOptionsLoading(true);
    Promise.all([
      getDeptOptions(controller.signal).then((depts: SysDeptOption[]) => {
        if (controller.signal.aborted) return;
        setDeptOptions(
          flattenTree(depts, DEPT_OPTION_TREE_ACCESSORS).map(
            ({ id, label }) => ({
              id,
              name: label,
            }),
          ),
        );
      }),
      getRoleOptions(controller.signal).then((options) => {
        if (controller.signal.aborted) return;
        // 非超管只能授予自己已持有的角色；提前过滤避免选中即 403
        setRoleOptions(
          isAdmin
            ? options
            : options.filter((role) =>
                (currentRoles ?? []).includes(role.roleKey),
              ),
        );
      }),
    ])
      .catch(() => {
        if (controller.signal.aborted) return;
        setOptionsError(true);
        toast.error("加载部门或角色列表失败");
      })
      .finally(() => {
        // 加载结束后解除禁用；abort 时不改状态，避免卸载后 setState
        if (!controller.signal.aborted) setOptionsLoading(false);
      });

    return () => controller.abort();
  }, [open, retry, isAdmin, currentRoles]);

  const retryOptions = useCallback(() => {
    setRetry((value) => value + 1);
  }, []);

  return {
    deptOptions,
    roleOptions,
    optionsError,
    optionsLoading,
    retryOptions,
  };
}
