/**
 * @file 认证 Cookie 工具函数
 *
 * 统一设置 Refresh Token 和 CSRF Token Cookie 的逻辑。
 * 将 Cookie 操作集中到工具函数中，避免服务层直接依赖 Express Response 对象，
 * 从而保证 @Res({ passthrough: true }) 与异常过滤器的兼容性。
 */

import { Request, Response } from "express";

/** Cookie 配置常量 */
const REFRESH_TOKEN_MAX_AGE = 7 * 24 * 60 * 60 * 1000; // 7 天
const CSRF_TOKEN_MAX_AGE = 7 * 24 * 60 * 60 * 1000; // 7 天

/**
 * 是否启用 Secure 标志
 *
 * 优先按当前请求的真实协议判断：反向代理通过 X-Forwarded-Proto 告知
 * 外部 TLS 终结，避免生产环境通过纯 HTTP 访问时浏览器直接丢弃 Cookie。
 * 未传请求时回退到 NODE_ENV（兼容内部调用/旧调用方）。
 *
 * 必须在调用时读取 NODE_ENV：esbuild 会把 import 提升到 main.ts 的
 * dotenv.config() 之前，模块初始化时缓存会导致 .env 中的 NODE_ENV 失效。
 */
export function isSecureRequest(req?: Request): boolean {
  // 显式配置优先：部署拓扑无法可靠传递 X-Forwarded-Proto 时，
  // 由运维直接固定 Secure 标志，避免信任链判断漂移。
  const override = process.env.COOKIE_SECURE?.trim().toLowerCase();
  if (override === "true") return true;
  if (override === "false") return false;

  if (!req) return process.env.NODE_ENV === "production";
  if (req.secure) return true;

  // 未配置受信代理时不信任 X-Forwarded-Proto：客户端可自行伪造该头，
  // 让浏览器在明文请求上写入 Secure Cookie（登录直接失效）。
  const trustProxy = process.env.TRUST_PROXY?.trim();
  if (!trustProxy || trustProxy === "0" || trustProxy === "false") {
    return false;
  }

  const forwarded = req.headers["x-forwarded-proto"];
  const proto = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  return (
    typeof proto === "string" &&
    proto.split(",")[0]?.trim().toLowerCase() === "https"
  );
}

/**
 * 设置 Refresh Token 到 HttpOnly Cookie
 *
 * HttpOnly: 防止 XSS 读取
 * Secure: 生产环境仅 HTTPS
 * SameSite=Lax: 防止 CSRF
 * MaxAge: 7 天
 */
export function setRefreshTokenCookie(
  res: Response,
  token: string,
  req?: Request,
): void {
  res.cookie("refresh_token", token, {
    httpOnly: true,
    secure: isSecureRequest(req),
    sameSite: "lax",
    maxAge: REFRESH_TOKEN_MAX_AGE,
    path: "/",
  });
}

/**
 * 设置 CSRF Token 到非 HttpOnly Cookie
 *
 * 前端通过 document.cookie 读取此值，
 * 然后在请求头 X-CSRF-Token 中携带，实现 CSRF 双重提交校验
 */
export function setCsrfTokenCookie(
  res: Response,
  token: string,
  req?: Request,
): void {
  res.cookie("csrf_token", token, {
    httpOnly: false,
    secure: isSecureRequest(req),
    sameSite: "lax",
    maxAge: CSRF_TOKEN_MAX_AGE,
    path: "/",
  });
}

/**
 * 设置完整的认证 Cookie（Refresh Token + CSRF Token）
 *
 * 在登录或刷新成功时调用，一次性设置两个 Cookie
 */
export function setAuthCookies(
  res: Response,
  refreshToken: string,
  csrfToken: string,
  req?: Request,
): void {
  setRefreshTokenCookie(res, refreshToken, req);
  setCsrfTokenCookie(res, csrfToken, req);
}

/**
 * 清除认证 Cookie
 *
 * 在登出时调用，清除所有认证相关的 Cookie
 */
export function clearAuthCookies(res: Response, req?: Request): void {
  const secure = isSecureRequest(req);
  res.clearCookie("refresh_token", { path: "/", secure });
  res.clearCookie("csrf_token", { path: "/", secure });
}
