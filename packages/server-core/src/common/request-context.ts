/**
 * @file 请求上下文存储
 *
 * 使用 Node.js AsyncLocalStorage 在异步调用链中共享请求级数据。
 * 主要用途：让 Prisma middleware 能获取当前登录用户信息，自动填充审计字段。
 *
 * 原理：
 * - 每个 HTTP 请求在同一个异步上下文中执行
 * - 中间件在请求开始时写入用户信息
 * - Prisma query middleware 在同一上下文中读取用户信息
 * - 请求结束后上下文自动销毁
 */

import { AsyncLocalStorage } from 'async_hooks';

/** 请求上下文数据 */
export interface RequestContextData {
  /** 当前登录用户ID（未认证请求为空） */
  userId?: string;
  /** 当前登录用户名（未认证请求为空） */
  username?: string;
  /** 当前请求的 X-Request-Id，由 RequestIdMiddleware 在请求入口写入 */
  requestId?: string;
}

/**
 * 请求上下文存储
 *
 * 每个请求独立的异步本地存储，生命周期与请求一致
 */
export const requestContextStore = new AsyncLocalStorage<RequestContextData>();
