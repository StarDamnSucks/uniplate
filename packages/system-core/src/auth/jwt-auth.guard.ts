/**
 * @file JWT 认证守卫
 *
 * 全局守卫，拦截所有请求并验证 JWT Token。
 * 未携带 Token 或 Token 无效时返回 401 Unauthorized。
 *
 * 支持 @Public() 装饰器：被标记的接口将跳过认证校验。
 */

import {
  Injectable,
  ExecutionContext,
  UnauthorizedException,
  Inject,
} from "@nestjs/common";
import { AuthGuard } from "@nestjs/passport";
import { Reflector } from "@nestjs/core";
import { ERROR_CODES } from "@uniplate/contracts";
import { IS_PUBLIC_KEY } from "./public.decorator";

@Injectable()
export class JwtAuthGuard extends AuthGuard("jwt") {
  constructor(@Inject(Reflector) private reflector: Reflector) {
    super();
  }

  override canActivate(context: ExecutionContext) {
    // 检查是否标记为公开接口，是则跳过认证
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;
    return super.canActivate(context);
  }

  /**
   * 重写 handleRequest，统一错误消息，防止泄露 JWT 内部信息
   */
  override handleRequest<TUser>(
    err: Error | null,
    user: TUser | undefined,
    _info: unknown,
  ): TUser {
    if (err || !user) {
      throw err || new UnauthorizedException({ code: ERROR_CODES.AUTH_TOKEN_INVALID, message: "认证失败，请重新登录" });
    }
    return user;
  }
}
