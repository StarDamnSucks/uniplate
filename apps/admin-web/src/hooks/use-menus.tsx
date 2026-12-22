/**
 * 动态菜单 Hook
 *
 * 从后端加载菜单树，转换为前端 NavGroup[] 格式，
 * 并根据用户权限过滤可见菜单。
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { getMenuTree } from "@/services/menu";
import type { SysMenu } from "@/types/models";
import { useAuthStore } from "@/stores/auth/auth-provider";
import { buildMenuGroups } from "@/lib/menu-nav";
import type { NavGroup } from "@/navigation/sidebar/sidebar-items";

export interface MenusContextValue {
  groups: NavGroup[];
  isLoading: boolean;
  error: Error | null;
  isReady: boolean;
  refreshMenus: () => void;
}

const MenusContext = createContext<MenusContextValue | null>(null);

/**
 * 菜单数据 Provider
 *
 * 在布局层只挂载一次，侧栏与搜索框共享同一份菜单与请求，
 * 避免重复调用 GET /sys-menus/tree。
 */
export function MenusProvider({ children }: { children: ReactNode }) {
  // 注意：Zustand v5 的 selector 必须返回稳定引用，避免无限循环
  const isReady = useAuthStore((s) => s.isReady);
  // 菜单树只依赖是否拿到 Access Token：refresh 成功后即可与 /auth/me
  // 并行请求，不必等用户信息与权限加载完成。
  const hasAccessToken = useAuthStore((s) => s.accessToken !== null);
  const permissions = useAuthStore((s) => s.permissions);
  const [backendMenus, setBackendMenus] = useState<SysMenu[] | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const fetchedRef = useRef(false);
  const mountedRef = useRef(false);
  const controllerRef = useRef<AbortController | null>(null);
  const [refreshTrigger, setRefreshTrigger] = useState(0);

  const refreshMenus = useCallback(() => {
    // 保留旧菜单树直到新请求成功：清空会让侧栏瞬间只剩「工作台」。
    fetchedRef.current = false;
    setIsLoading(true);
    setError(null);
    setRefreshTrigger((c) => c + 1);
  }, []);

  useEffect(() => {
    mountedRef.current = true;

    /**
     * 延迟到微任务再决定是否取消：
     * - StrictMode 会在同一轮同步执行 cleanup → setup，setup 会先把 mountedRef 置回 true，
     *   因此微任务中不会误取消仍在复用的首个请求；
     * - 真实卸载或刷新后，微任务执行时没有新的 setup 接管，才真正 abort。
     */
    const abortCurrentOnUnmount = () => {
      mountedRef.current = false;
      queueMicrotask(() => {
        if (mountedRef.current) return;
        controllerRef.current?.abort();
        controllerRef.current = null;
        fetchedRef.current = false;
      });
    };

    if (!hasAccessToken) {
      // 登出/会话清除后清空上一用户的菜单，避免重新登录时短暂看到旧菜单
      controllerRef.current?.abort();
      controllerRef.current = null;
      fetchedRef.current = false;
      setBackendMenus(null);
      setIsLoading(false);
      setError(null);
      return abortCurrentOnUnmount;
    }

    if (fetchedRef.current) {
      return abortCurrentOnUnmount;
    }

    // 刷新或依赖变化时，先取消上一轮请求，再发起新请求。
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;

    // 标记为已发起，避免 StrictMode 双执行导致重复请求；
    // 失败时回滚，允许 refreshMenus 重试。
    fetchedRef.current = true;
    setIsLoading(true);
    setError(null);

    getMenuTree(undefined, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setBackendMenus(data);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        fetchedRef.current = false;
        setError(err instanceof Error ? err : new Error(String(err)));
      })
      .finally(() => {
        if (!controller.signal.aborted) setIsLoading(false);
      });

    return abortCurrentOnUnmount;
  }, [hasAccessToken, refreshTrigger]); // refreshTrigger 变化时重新加载

  const allGroups = useMemo<NavGroup[]>(
    () => buildMenuGroups(backendMenus ?? [], permissions),
    [backendMenus, permissions],
  );

  const value = useMemo<MenusContextValue>(
    () => ({
      groups: allGroups,
      isLoading,
      error,
      isReady,
      refreshMenus,
    }),
    [allGroups, isLoading, error, isReady, refreshMenus],
  );

  return (
    <MenusContext.Provider value={value}>{children}</MenusContext.Provider>
  );
}

/**
 * 读取共享的菜单数据。
 *
 * 必须挂载在 MenusProvider 内（DashboardLayout 已统一包裹）。
 */
export function useMenus(): MenusContextValue {
  const context = useContext(MenusContext);
  if (!context) {
    throw new Error("Missing MenusProvider");
  }
  return context;
}

/**
 * 可选的菜单上下文。
 *
 * 用于在可能脱离 MenusProvider 渲染的组件（如角色管理表格）中
 * 触发侧栏刷新；没有 Provider 时返回 null，不抛错。
 */
export function useMenusOptional(): MenusContextValue | null {
  return useContext(MenusContext);
}
