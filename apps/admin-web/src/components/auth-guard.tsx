import { useContext, useEffect, useReducer, useRef, useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import {
  AuthSessionRetryContext,
  useAuthStore,
} from "@/stores/auth/auth-provider";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

/** 会话恢复超时时间（毫秒），超时后显示提示，不自动跳转 */
const AUTH_GUARD_TIMEOUT = 30_000;

/**
 * 认证守卫状态
 * - loading: 等待会话恢复
 * - timedOut: 恢复超时
 * - ready: 就绪（已登录或未登录）
 */
type GuardState =
  | { status: "loading" }
  | { status: "timedOut" }
  | { status: "ready"; authenticated: boolean };

type GuardAction =
  { type: "TIMED_OUT" } | { type: "READY"; authenticated: boolean };

function guardReducer(state: GuardState, action: GuardAction): GuardState {
  switch (action.type) {
    case "TIMED_OUT":
      // 仅在 loading 状态下超时才转换为 timedOut
      if (state.status === "loading") return { status: "timedOut" };
      return state;
    case "READY":
      return { status: "ready", authenticated: action.authenticated };
    default:
      return state;
  }
}

/**
 * 认证守卫 - 未登录时重定向到登录页
 *
 * 使用 useReducer 保证状态转换原子性，避免 useEffect 竞态导致的闪烁。
 * 带超时机制：防止网络异常导致永久 loading。
 */
export function AuthGuard({ children }: { children: React.ReactNode }) {
  const isReady = useAuthStore((s) => s.isReady);
  const isDegraded = useAuthStore((s) => s.isDegraded);
  const accessToken = useAuthStore((s) => s.accessToken);
  const user = useAuthStore((s) => s.user);
  const clearAuth = useAuthStore((s) => s.clearAuth);
  const retrySession = useContext(AuthSessionRetryContext);
  const [retrying, setRetrying] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const dispatchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [state, dispatch] = useReducer(guardReducer, { status: "loading" });
  const isAuthenticated =
    state.status === "ready" ? state.authenticated : false;
  // 保留最近一次会话但未加载到用户信息：即使旧状态没有 isDegraded 标记，
  // 也按降级处理，避免直接放行后全站权限为空。
  // 没有 accessToken（网络失败/未登录）时不进入降级页，交给正常跳转登录。
  const sessionDegraded = !!accessToken && (isDegraded || (isReady && !user));

  // 所有状态转换统一放在 useEffect 中，避免 render 阶段产生副作用
  useEffect(() => {
    // isReady 后持续同步认证状态；运行期 clearAuth 也应立即跳转登录页
    if (isReady) {
      const authenticated = !!(accessToken || user);
      const alreadySynced =
        state.status === "ready" && isAuthenticated === authenticated;
      if (!alreadySynced) {
        dispatch({ type: "READY", authenticated });
      }
      return;
    }

    // 超时计时器
    if (state.status === "loading") {
      dispatchTimerRef.current = setTimeout(() => {
        dispatch({ type: "TIMED_OUT" });
      }, AUTH_GUARD_TIMEOUT);
    }

    return () => {
      if (dispatchTimerRef.current) {
        clearTimeout(dispatchTimerRef.current);
        dispatchTimerRef.current = null;
      }
    };
  }, [isReady, state.status, isAuthenticated, accessToken, user]);

  // 会话降级：accessToken 已拿到但用户信息加载失败。
  // 此时权限为空，若直接放行会导致全站 403 且无法自愈，必须提供重试入口。
  if (sessionDegraded) {
    const handleRetry = async () => {
      if (!retrySession) {
        window.location.reload();
        return;
      }
      setRetrying(true);
      try {
        await retrySession();
      } finally {
        setRetrying(false);
      }
    };

    if (retrying) {
      return (
        <div className="flex h-dvh items-center justify-center">
          <Spinner className="size-8" />
        </div>
      );
    }

    return (
      <div className="flex h-dvh flex-col items-center justify-center gap-4 px-4">
        <div className="text-destructive text-lg font-semibold">
          会话信息加载失败
        </div>
        <p className="text-muted-foreground text-center text-sm">
          登录状态已恢复，但用户信息未能加载。请重试，或重新登录。
        </p>
        <div className="flex gap-3">
          <Button onClick={() => void handleRetry()}>重新加载会话</Button>
          <Button
            variant="outline"
            onClick={() => {
              clearAuth();
              void navigate("/auth/login", {
                state: { from: location },
                replace: true,
              });
            }}
          >
            返回登录
          </Button>
        </div>
      </div>
    );
  }

  // 超时后 → 显示错误提示，防止自动跳转破坏 SPA 状态
  if (state.status === "timedOut") {
    return (
      <div className="flex h-dvh flex-col items-center justify-center gap-4">
        <div className="text-destructive text-lg font-semibold">
          会话恢复超时
        </div>
        <p className="text-muted-foreground text-sm">
          登录状态未能恢复，请尝试重新登录
        </p>
        <Button
          onClick={() => {
            void navigate("/auth/login", {
              state: { from: location },
              replace: true,
            });
          }}
        >
          返回登录
        </Button>
      </div>
    );
  }

  // 还在加载用户信息
  if (state.status === "loading") {
    return (
      <div className="flex h-dvh items-center justify-center">
        <Spinner className="size-8" />
      </div>
    );
  }

  // 就绪但未登录（直接读 store，避免 clearAuth 后 state 尚未同步的瞬时放行）
  if ((isReady && !accessToken && !user) || !state.authenticated) {
    return <Navigate to="/auth/login" state={{ from: location }} replace />;
  }

  // 首次登录/重置密码后必须先改密
  if (user?.mustChangePassword) {
    return <Navigate to="/auth/change-password" replace />;
  }

  return <>{children}</>;
}
