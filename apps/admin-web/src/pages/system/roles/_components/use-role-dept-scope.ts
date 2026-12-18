/**
 * @file 角色自定义数据权限部门加载
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { getDeptOptions, type SysDeptOption } from "@/services/dept";
import { getRoleDepts, type SysRole } from "@/services/role";
import { DATA_SCOPE } from "@uniplate/contracts/client";

interface UseRoleDeptScopeOptions {
  open: boolean;
  isEdit: boolean;
  selectedRole: SysRole | null;
  dataScope: string;
}

/** 角色自定义部门选择状态与加载逻辑 */
export function useRoleDeptScope({
  open,
  isEdit,
  selectedRole,
  dataScope,
}: UseRoleDeptScopeOptions) {
  const [deptTree, setDeptTree] = useState<SysDeptOption[]>([]);
  const [selectedDeptIds, setSelectedDeptIds] = useState<Set<string>>(
    new Set(),
  );
  /** 服务端已保存的部门集合，用于判断编辑时是否需要重新授权 */
  const [initialDeptIds, setInitialDeptIds] = useState<Set<string>>(new Set());
  const [loadingDepts, setLoadingDepts] = useState(false);
  const [deptsError, setDeptsError] = useState(false);
  const [loadingRoleDepts, setLoadingRoleDepts] = useState(false);
  const [roleDeptsError, setRoleDeptsError] = useState(false);
  const [retryKey, setRetryKey] = useState(0);
  /** 已拉取过服务端基线的角色，用于避免 dataScope 往返触发重复拉取 */
  const loadedRoleIdRef = useRef<string | null>(null);

  const clearSelectedDepts = useCallback(() => {
    setSelectedDeptIds(new Set());
    setInitialDeptIds(new Set());
    loadedRoleIdRef.current = null;
  }, []);

  const toggleDept = useCallback((deptId: string, checked: boolean) => {
    setSelectedDeptIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(deptId);
      else next.delete(deptId);
      return next;
    });
  }, []);

  const retry = useCallback(() => {
    // 手动重试必须绕过「同一角色已加载」短路
    loadedRoleIdRef.current = null;
    setRetryKey((value) => value + 1);
  }, []);

  // 仅当数据权限为“自定义”时才需要加载部门树
  useEffect(() => {
    if (!open || dataScope !== String(DATA_SCOPE.CUSTOM)) {
      setLoadingDepts(false);
      setDeptsError(false);
      return;
    }

    const controller = new AbortController();
    setLoadingDepts(true);
    setDeptsError(false);
    getDeptOptions(controller.signal)
      .then((tree) => {
        if (controller.signal.aborted) return;
        setDeptTree(tree);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setDeptsError(true);
        toast.error("加载部门数据权限失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingDepts(false);
      });

    return () => controller.abort();
  }, [open, dataScope, retryKey]);

  // 仅编辑角色且选择“自定义数据”时加载已授权部门。
  // 关键约束：dataScope 往返切换只是显隐控制，只要该角色的服务端基线已拉取过，
  // 就不再重复拉取，否则会把用户未保存的勾选静默覆盖回服务端旧值。
  useEffect(() => {
    if (!open || !isEdit || !selectedRole) {
      loadedRoleIdRef.current = null;
      setLoadingRoleDepts(false);
      setRoleDeptsError(false);
      setInitialDeptIds(new Set());
      return;
    }

    // 非自定义范围只隐藏选择区，保留已加载的基线与用户勾选
    if (dataScope !== String(DATA_SCOPE.CUSTOM)) {
      setLoadingRoleDepts(false);
      setRoleDeptsError(false);
      return;
    }

    // 同一角色已加载过服务端基线：保留当前选择，仅确保基线不变
    if (loadedRoleIdRef.current === selectedRole.id) {
      setLoadingRoleDepts(false);
      setRoleDeptsError(false);
      return;
    }

    const controller = new AbortController();
    setLoadingRoleDepts(true);
    setRoleDeptsError(false);
    getRoleDepts(selectedRole.id, controller.signal)
      .then((deptIds) => {
        if (controller.signal.aborted) return;
        loadedRoleIdRef.current = selectedRole.id;
        const ids = new Set(deptIds);
        // 只有换角色/手动重试才会走到这里，直接以服务端基线为准
        setSelectedDeptIds(ids);
        setInitialDeptIds(new Set(ids));
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setRoleDeptsError(true);
        toast.error("加载角色自定义部门失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingRoleDepts(false);
      });

    return () => controller.abort();
  }, [open, isEdit, selectedRole, dataScope, retryKey]);

  return {
    deptTree,
    selectedDeptIds,
    initialDeptIds,
    toggleDept,
    clearSelectedDepts,
    loading: loadingDepts || loadingRoleDepts,
    error: deptsError || roleDeptsError,
    retry,
  };
}
