/**
 * @file 强制修改密码守卫
 *
 * 当用户被标记 mustChangePassword 时，仅允许访问改密、当前用户信息与登出接口。
 */

import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from "@nestjs/common";
import { ERROR_CODES } from "@uniplate/contracts";

/** 守卫需要的最小请求结构（Express Request 结构上满足） */
interface MustChangePasswordRequest {
  path: string;
  user?: { mustChangePassword?: boolean };
}

/** 强制改密期间允许访问的路径 */
const ALLOWED_PATHS = new Set([
  "/auth/change-password",
  "/auth/me",
  "/auth/logout",
]);

/**
 * 归一化请求路径
 *
 * Express 默认不是大小写敏感的，且 `/auth/me/` 与 `/auth/me` 会命中同一个
 * handler。白名单是精确匹配，必须先去尾斜杠并统一小写，否则 `/Auth/Me`
 * 或带尾斜杠的请求会被 403「请先修改初始密码」，且看不出原因。
 */
function normalizePath(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  return trimmed.length > 0 ? trimmed.toLowerCase() : "/";
}

@Injectable()
export class MustChangePasswordGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request =
      context.switchToHttp().getRequest<MustChangePasswordRequest>();
    const user = request.user;

    if (!user?.mustChangePassword) return true;
    if (ALLOWED_PATHS.has(normalizePath(request.path))) return true;

    throw new ForbiddenException({ code: ERROR_CODES.AUTH_MUST_CHANGE_PASSWORD, message: "请先修改初始密码" });
  }
}
