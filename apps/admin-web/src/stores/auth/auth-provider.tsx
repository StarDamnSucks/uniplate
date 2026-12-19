import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { type StoreApi, useStore } from "zustand";
import { type AuthStore, createAuthStore } from "./auth-store";
import { getCurrentUser, refreshToken } from "@/services/auth";
import {
  setAccessTokenGetter,
  setAccessTokenSetter,
  setClearAuthCallback,
  setNavigateCallback,
  setSessionEpochGetter,
} from "@/services/api";

import { withTimeout } from "@/lib/async";
import { subscribeLogout } from "@/lib/auth-channel";
import { clearCachedCsrfToken } from "@/lib/csrf-token";

export const AuthStoreContext = createContext<StoreApi<AuthStore> | null>(null);

/** 会话恢复重试回调（供 AuthGuard 降级态使用） */
export const AuthSessionRetryContext = createContext<
  (() => Promise<void>) | null
>(null);

/** 会话恢复超时时间（毫秒） */
const SESSION_RESTORE_TIMEOUT = 10_000;

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const navigate = useNavigate();
  const location = useLocation();
  const locationRef = useRef(location);
  const [store] = useState(() => createAuthStore());
  const restoreDoneRef = useRef(false);

  // 保持最新 location，供导航回调读取，避免每次路由变化都重新注册回调
  useEffect(() => {
    locationRef.current = location;
  }, [location]);

  // 注意：以下两个 useEffect 之间存在隐含的顺序依赖关系：
  // 第一个 effect 注册回调函数到 api.ts 的模块级变量，
  // 第二个 effect 依赖这些回调触发会话恢复。
  // React 保证 effect 按声明顺序执行，因此顺序依赖是安全的。

  useEffect(() => {
    // 注册 token 获取/设置/清除函数和导航回调（避免循环依赖）
    setAccessTokenGetter(() => store.getState().accessToken);
    setAccessTokenSetter((token) => store.getState().setAccessToken(token));
    setSessionEpochGetter(() => store.getState().sessionEpoch);
    setClearAuthCallback(() => store.getState().clearAuth());
    setNavigateCallback((path) => {
      if (path === "/auth/login") {
        // 保留当前页面，登录后可回到原位置
        void navigate(path, {
          replace: true,
          state: { from: locationRef.current },
        });
        return;
      }
      void navigate(path);
    });
  }, [store, navigate]);

  // 其他标签页登出时同步清除本地会话，避免旧 AT 在内存中继续使用
  useEffect(
    () =>
      subscribeLogout(() => {
        // 不因本地无 token 提前 return：会话恢复中的标签页此时 accessToken
        // 仍为 null，但 epoch 必须推进，否则晚到的 refresh 结果会被写回。
        // CSRF 缓存也必须无条件清理，避免下一次请求携带已失效的值。
        clearCachedCsrfToken();
        const hadToken = Boolean(store.getState().accessToken);
        store.getState().clearAuth();
        // 本标签页已自行登出（无 token 且未恢复完成）时无需重复导航
        if (!hadToken) return;
        void navigate("/auth/login", {
          replace: true,
          state: { from: locationRef.current },
        });
      }),
    [store, navigate],
  );

  /** 带超时的会话恢复；失败时保留 token 并标记降级，供 AuthGuard 提供重试入口 */
  const restoreSession = useCallback(async () => {
    // 捕获会话代际：refresh → /auth/me 期间若发生跨标签登出/clearAuth，
    // 晚到的结果必须丢弃，否则会把 token/user 写回，AuthGuard 重新放行。
    const epoch = store.getState().sessionEpoch;
    try {
      // 尝试用 Refresh Token 获取新的 Access Token
      const refreshResult = await withTimeout(
        (signal) => refreshToken(signal, epoch),
        SESSION_RESTORE_TIMEOUT,
        "session-restore-timeout",
      );

      const { accessToken } = refreshResult;
      if (!store.getState().setAccessTokenIfCurrent(epoch, accessToken)) {
        return;
      }

      // 用新 token 获取用户信息（也加超时保护）
      // 如果获取用户信息失败，仍保持 accessToken，只做一次重试
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const user = await withTimeout(
            (signal) => getCurrentUser(signal),
            SESSION_RESTORE_TIMEOUT,
            "get-user-timeout",
          );
          store.getState().setUserIfCurrent(epoch, user);
          return; // 成功获取用户信息（或会话已被清除，丢弃晚到结果）
        } catch (error) {
          if (store.getState().sessionEpoch !== epoch) return;
          const status = (
            error as { response?: { status?: number } } | undefined
          )?.response?.status;
          // 401/403 说明 refresh 成功但会话仍无效（账号被停用/删除、authVersion
          // 变更、IP 白名单、权限相关 403）。这不是「可重试」的网络错误：
          // 继续重试只会重入 restoreSession 再发一次 POST /auth/refresh，
          // 单会话策略下每重试一次就轮换一次 RT，把其它标签页踢下线。
          if (status === 401 || status === 403) {
            clearCachedCsrfToken();
            store.getState().clearAuthIfCurrent(epoch);
            return;
          }
          // 超时/网络/429/5xx：保留 accessToken，短暂等待后只重试 /auth/me
          if (attempt < 2) {
            await new Promise((r) => setTimeout(r, 1000));
          } else {
            store.getState().markSessionDegradedIfCurrent(epoch);
          }
        }
      }
    } catch (error) {
      // 会话已被其他标签页/401 清除时，不再重复清理或标记
      if (store.getState().sessionEpoch !== epoch) return;
      const status = (error as { response?: { status?: number } } | undefined)
        ?.response?.status;
      if (status === 401 || status === 403) {
        // 会话确实失效：清除认证状态并让 AuthGuard 跳转登录页
        clearCachedCsrfToken();
        store.getState().clearAuthIfCurrent(epoch);
      } else {
        // 网络错误/5xx/429/超时：保留认证状态，供 AuthGuard 提供重试入口
        store.getState().markSessionDegradedIfCurrent(epoch);
      }
    }
  }, [store]);

  useEffect(() => {
    // 仅首次挂载时恢复会话，避免路由导航时重复执行
    if (restoreDoneRef.current) return;
    restoreDoneRef.current = true;
    void restoreSession();
  }, [restoreSession]);

  return (
    <AuthSessionRetryContext.Provider value={restoreSession}>
      <AuthStoreContext.Provider value={store}>
        {children}
      </AuthStoreContext.Provider>
    </AuthSessionRetryContext.Provider>
  );
}

export function useAuthStore<T>(selector: (state: AuthStore) => T): T {
  const store = useContext(AuthStoreContext);
  if (!store) throw new Error("Missing AuthProvider");
  return useStore(store, selector);
}
