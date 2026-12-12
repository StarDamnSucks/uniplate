/**
 * @file 会话视图刷新
 *
 * 角色/权限类变更（授权、删除角色）成功后，需要同时刷新侧栏菜单与当前用户的
 * 权限集合。两处刷新都要按会话代际校验写回，避免登出后晚到的结果覆盖新会话。
 */

import { useCallback } from "react";
import { toast } from "sonner";

import { useMenusOptional } from "@/hooks/use-menus";
import { getCurrentUser } from "@/services/auth";
import { useAuthStore } from "@/stores/auth/auth-provider";
import { logError } from "@/lib/api-error";

/**
 * 返回一个刷新回调：重建侧栏菜单树，并重新拉取 /auth/me 更新权限。
 *
 * 仅在「变更的角色属于当前用户」时才需要重拉用户信息，由调用方决定；
 * 这里提供无条件刷新的版本，供删除角色等无法预先判断的场景使用。
 */
export function useSessionRefresh() {
  const menus = useMenusOptional();
  const setUserIfCurrent = useAuthStore((s) => s.setUserIfCurrent);
  const sessionEpoch = useAuthStore((s) => s.sessionEpoch);

  return useCallback(
    (options: { refreshUser?: boolean } = {}) => {
      const { refreshUser = true } = options;
      menus?.refreshMenus();
      if (!refreshUser) return;
      void getCurrentUser()
        .then((user) => setUserIfCurrent(sessionEpoch, user))
        .catch((error) => {
          // 刷新当前用户失败不影响变更结果，下次进入页面/重新登录会重新加载。
          // 但必须留痕并给出可感知提示：否则侧栏菜单已更新、按钮级权限仍是
          // 旧集合，最长持续到用户手动刷新页面。
          logError("刷新当前用户权限失败", error);
          toast.error("权限信息刷新失败，请刷新页面以同步权限");
        });
    },
    [menus, sessionEpoch, setUserIfCurrent],
  );
}
