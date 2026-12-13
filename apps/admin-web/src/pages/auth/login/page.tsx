import { APP_CONFIG } from "@/config/app-config";

import { LoginForm } from "../_components/login-form";

export default function LoginPage() {
  return (
    <>
      <div className="mx-auto flex w-full flex-col justify-center space-y-6 sm:w-88">
        <div className="space-y-2 text-center">
          <p className="font-mono text-xs tracking-widest text-muted-foreground">
            UNIPLATE
          </p>
          <h1 className="font-semibold text-3xl tracking-tight">登录</h1>
          <p className="text-muted-foreground text-sm">请输入您的账号信息</p>
        </div>
        <LoginForm />
      </div>

      <div className="absolute bottom-5 w-full px-10 text-center text-xs text-muted-foreground">
        {APP_CONFIG.copyright}
      </div>
    </>
  );
}
