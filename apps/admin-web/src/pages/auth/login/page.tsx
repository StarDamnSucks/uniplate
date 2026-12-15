import { APP_CONFIG } from "@/config/app-config";
import { Link } from "react-router-dom";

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

      <div className="absolute bottom-5 w-full space-y-1.5 px-10 text-center text-xs text-muted-foreground">
        <p>
          登录即表示您同意
          <Link
            to="/privacy"
            className="mx-1 underline underline-offset-4 hover:text-foreground"
          >
            《隐私政策》
          </Link>
          并同意按政策处理个人信息。
        </p>
        <p>{APP_CONFIG.copyright}</p>
      </div>
    </>
  );
}
