import React from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { Controller, useForm } from "react-hook-form";
import { useLocation, useNavigate } from "react-router-dom";
import { Eye, EyeOff } from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { login, getCurrentUser, logout } from "@/services/auth";
import { useAuthStore } from "@/stores/auth/auth-provider";
import { getErrorMessage, logError } from "@/lib/api-error";
import { withTimeout } from "@/lib/async";
import { isSafeInternalPath } from "@/lib/url";
import { useSubmitGuard } from "@/hooks/use-submit-guard";

const formSchema = z.object({
  username: z.string().min(1, { message: "请输入用户名" }),
  // 登录不套用密码策略：历史短口令仍应能提交，是否匹配由后端认证服务判断
  password: z.string().min(1, { message: "请输入密码" }),
});

export function LoginForm() {
  const navigate = useNavigate();
  const location = useLocation();
  const setAccessTokenIfCurrent = useAuthStore(
    (s) => s.setAccessTokenIfCurrent,
  );
  const clearAuthIfCurrent = useAuthStore((s) => s.clearAuthIfCurrent);
  const setUserIfCurrent = useAuthStore((s) => s.setUserIfCurrent);
  const getSessionEpoch = useAuthStore((s) => s.getSessionEpoch);
  const { submitting, beginSubmit, endSubmit } = useSubmitGuard();
  const [showPassword, setShowPassword] = React.useState(false);

  const form = useForm<z.infer<typeof formSchema>>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      username: "",
      password: "",
    },
  });

  /**
   * 登录在途时会话代际已变化（通常来自其它标签页登出）：
   * 服务端此刻已轮换 refresh_token_hash 并写入 Cookie，
   * 必须明确告知用户并主动清理刚建立的 Cookie，否则会出现
   * 「看起来没登录、但刷新页面又变成已登录」的错乱状态。
   */
  const abandonStaleLogin = React.useCallback(
    (epoch: number) => {
      toast.error("登录期间会话已失效，请重新登录");
      clearAuthIfCurrent(epoch);
      void logout().catch((logoutError) => {
        logError("清理失效登录会话失败", logoutError);
      });
    },
    [clearAuthIfCurrent],
  );

  const onSubmit = async (data: z.infer<typeof formSchema>) => {
    // ref 级同步拦截，避免 React 重渲染前快速双击发出两次登录
    if (!beginSubmit()) return;
    // 捕获会话代际：登录请求在途时若另一标签页登出（广播 → clearAuth → epoch+1），
    // 晚到的 token/user 不能写回，否则 AuthGuard 会凭旧会话继续放行最长 15 分钟。
    const epoch = getSessionEpoch();
    try {
      const result = await login({
        username: data.username,
        password: data.password,
      });
      if (!setAccessTokenIfCurrent(epoch, result.accessToken)) {
        abandonStaleLogin(epoch);
        return;
      }

      // 登录成功后立即获取用户信息和权限（带超时保护）
      try {
        const user = await withTimeout(
          (signal) => getCurrentUser(signal),
          10_000,
          "get-user-timeout",
        );
        if (!setUserIfCurrent(epoch, user)) {
          abandonStaleLogin(epoch);
          return;
        }
        if (user.mustChangePassword) {
          toast.success("请先修改初始密码");
          void navigate("/auth/change-password", { replace: true });
          return;
        }
      } catch (userError) {
        // 获取用户信息失败，清除认证状态防卡在 loading。
        // 仅在代际未变化时清除：否则会清掉其他标签页刚建立的新会话。
        logError("获取用户信息失败", userError);
        clearAuthIfCurrent(epoch);
        toast.error("登录成功但获取用户信息失败，请重试");
        return;
      }
      toast.success("登录成功");
      // 消费 AuthGuard 写入的 state.from，登录后回到用户原本要访问的深链接
      const from = (
        location.state as {
          from?: { pathname?: string; search?: string; hash?: string };
        } | null
      )?.from;
      const target = from?.pathname
        ? `${from.pathname}${from.search ?? ""}${from.hash ?? ""}`
        : null;
      const redirectTo =
        target && isSafeInternalPath(target) && !target.startsWith("/auth/")
          ? target
          : "/dashboard/default";
      void navigate(redirectTo, { replace: true });
    } catch (error: unknown) {
      toast.error(getErrorMessage(error, "登录失败，请重试"));
    } finally {
      endSubmit();
    }
  };

  return (
    <form
      noValidate
      onSubmit={(event) => {
        void form.handleSubmit(onSubmit)(event);
      }}
      className="flex flex-col gap-4"
    >
      <FieldGroup className="gap-4">
        <Controller
          control={form.control}
          name="username"
          render={({ field, fieldState }) => (
            <Field className="gap-1.5" data-invalid={fieldState.invalid}>
              <FieldLabel htmlFor="login-username">用户名</FieldLabel>
              <Input
                {...field}
                id="login-username"
                type="text"
                placeholder="请输入用户名"
                autoComplete="username"
                autoFocus
                aria-label="用户名"
                aria-invalid={fieldState.invalid}
                aria-describedby={
                  fieldState.invalid ? "login-username-error" : undefined
                }
              />
              {fieldState.invalid && (
                <FieldError
                  id="login-username-error"
                  errors={[fieldState.error]}
                />
              )}
            </Field>
          )}
        />
        <Controller
          control={form.control}
          name="password"
          render={({ field, fieldState }) => (
            <Field className="gap-1.5" data-invalid={fieldState.invalid}>
              <FieldLabel htmlFor="login-password">密码</FieldLabel>
              <div className="relative">
                <Input
                  {...field}
                  id="login-password"
                  type={showPassword ? "text" : "password"}
                  placeholder="••••••••"
                  autoComplete="current-password"
                  aria-label="密码"
                  aria-invalid={fieldState.invalid}
                  aria-describedby={
                    fieldState.invalid ? "login-password-error" : undefined
                  }
                  className="pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((value) => !value)}
                  aria-label={showPassword ? "隐藏密码" : "显示密码"}
                  className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground"
                >
                  {showPassword ? (
                    <EyeOff className="size-4" />
                  ) : (
                    <Eye className="size-4" />
                  )}
                </button>
              </div>
              {fieldState.invalid && (
                <FieldError
                  id="login-password-error"
                  errors={[fieldState.error]}
                />
              )}
            </Field>
          )}
        />
      </FieldGroup>
      <Button className="w-full" type="submit" disabled={submitting}>
        {submitting ? "登录中..." : "登录"}
      </Button>
    </form>
  );
}
