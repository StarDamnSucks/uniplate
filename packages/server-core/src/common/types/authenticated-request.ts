/**
 * @file 已认证请求类型定义
 *
 * 扩展 Express Request 类型，添加经过 JWT 认证后的 user 属性。
 * 替代 `(req as any).user` 的不安全写法。
 */

import { Request } from 'express';
import { CurrentUser } from './current-user';

/**
 * 已认证的 Express 请求对象
 *
 * 在 JwtAuthGuard 通过后，req.user 会被填充为 CurrentUser。
 * 用于需要访问当前登录用户的控制器方法。
 *
 * @example
 * @Post('logout')
 * async logout(@Req() req: AuthenticatedRequest) {
 *   const userId = req.user.id;  // 类型安全
 * }
 */
export interface AuthenticatedRequest extends Request {
  /** 当前登录用户（由 JwtAuthGuard 注入，测试环境中可能未设置） */
  user?: CurrentUser;
}
