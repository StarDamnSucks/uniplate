import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { useNavigate } from "react-router-dom";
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
import { changePassword } from "@/services/auth";
import { clearCachedCsrfToken } from "@/services/api";
import { useAuthStore } from "@/stores/auth/auth-provider";
import { getErrorMessage, logError } from "@/lib/api-error";
import { broadcastLogout } from "@/lib/auth-channel";
import { validatePassword } from "@/lib/password-policy";

const formSchema = z
  .object({
    oldPassword: z.string().min(1, "请输入原密码"),
    newPassword: z.string().superRefine((value, ctx) => {
      const message = validatePassword(value);
      if (message) ctx.addIssue({ code: "custom", message });
    }),
    confirmPassword: z.string().min(1, "请确认新密码"),
  })
  .refine((values) => values.newPassword === values.confirmPassword, {
    message: "两次输入的新密码不一致",
    path: ["confirmPassword"],
  })
  .refine((values) => values.newPassword !== values.oldPassword, {
    message: "新密码不能与原密码相同",
    path: ["newPassword"],
  });

type FormValues = z.infer<typeof formSchema>;

export default function ChangePasswordPage() {
  const navigate = useNavigate();
  const clearAuth = useAuthStore((state) => state.clearAuth);
  const accessToken = useAuthStore((state) => state.accessToken);
  const isReady = useAuthStore((state) => state.isReady);
  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      oldPassword: "",
      newPassword: "",
      confirmPassword: "",
    },
  });

  // 刷新直链时先等待会话恢复，避免 isReady 前误判「请先登录」闪烁
  if (!isReady) {
    return (
      <div className="flex h-40 items-center justify-center">
        <div className="text-muted-foreground text-sm">正在恢复登录状态...</div>
      </div>
    );
  }

  if (!accessToken) {
    return (
      <div className="mx-auto flex w-full max-w-sm flex-col gap-4 text-center">
        <h1 className="font-semibold text-2xl tracking-tight">请先登录</h1>
        <Button
          onClick={() => {
            void navigate("/auth/login", { replace: true });
          }}
        >
          返回登录
        </Button>
      </div>
    );
  }

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      await changePassword({
        oldPassword: values.oldPassword,
        newPassword: values.newPassword,
      });
      toast.success("密码修改成功，请重新登录");
      clearCachedCsrfToken();
      broadcastLogout();
      clearAuth();
      void navigate("/auth/login", { replace: true });
    } catch (error) {
      logError("修改密码失败", error);
      toast.error(getErrorMessage(error, "修改密码失败"));
    }
  });

  return (
    <div className="mx-auto flex w-full flex-col justify-center space-y-6 sm:w-100">
      <div className="space-y-2 text-center">
        <p className="font-mono text-xs tracking-widest text-muted-foreground">
          UNIPLATE
        </p>
        <h1 className="font-semibold text-3xl tracking-tight">修改密码</h1>
        <p className="text-muted-foreground text-sm">
          首次登录需要修改初始密码后才能继续使用
        </p>
      </div>

      <form
        noValidate
        onSubmit={(event) => {
          void onSubmit(event);
        }}
        className="flex flex-col gap-4"
      >
        <FieldGroup className="gap-4">
          <Field data-invalid={!!form.formState.errors.oldPassword}>
            <FieldLabel htmlFor="old-password">原密码</FieldLabel>
            <Input
              id="old-password"
              type="password"
              autoComplete="current-password"
              aria-invalid={!!form.formState.errors.oldPassword}
              {...form.register("oldPassword")}
            />
            {form.formState.errors.oldPassword && (
              <FieldError errors={[form.formState.errors.oldPassword]} />
            )}
          </Field>

          <Field data-invalid={!!form.formState.errors.newPassword}>
            <FieldLabel htmlFor="new-password">新密码</FieldLabel>
            <Input
              id="new-password"
              type="password"
              placeholder="至少8位，含字母和数字"
              autoComplete="new-password"
              aria-invalid={!!form.formState.errors.newPassword}
              {...form.register("newPassword")}
            />
            {form.formState.errors.newPassword && (
              <FieldError errors={[form.formState.errors.newPassword]} />
            )}
          </Field>

          <Field data-invalid={!!form.formState.errors.confirmPassword}>
            <FieldLabel htmlFor="confirm-password">确认新密码</FieldLabel>
            <Input
              id="confirm-password"
              type="password"
              autoComplete="new-password"
              aria-invalid={!!form.formState.errors.confirmPassword}
              {...form.register("confirmPassword")}
            />
            {form.formState.errors.confirmPassword && (
              <FieldError errors={[form.formState.errors.confirmPassword]} />
            )}
          </Field>
        </FieldGroup>

        <Button type="submit" disabled={form.formState.isSubmitting}>
          {form.formState.isSubmitting ? "提交中..." : "确认修改"}
        </Button>
      </form>
    </div>
  );
}
