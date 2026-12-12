/**
 * @file 公开接口装饰器
 *
 * 标记不需要 JWT 认证的公开接口。
 * 配合 JwtAuthGuard 使用，被标记的接口将跳过认证校验。
 *
 * 适用于登录、注册、健康检查等无需身份验证的端点。
 */

import { SetMetadata } from '@nestjs/common';

/** 公开接口元数据的键名 */
export const IS_PUBLIC_KEY = 'isPublic';

/**
 * 公开接口装饰器
 *
 * 标记控制器方法为公开接口，无需 JWT Token 即可访问。
 *
 * @returns NestJS 元数据装饰器
 *
 * @example
 * @Public()
 * @Post('login')
 * async login() { ... }
 */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
