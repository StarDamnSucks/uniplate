/**
 * @file 认证 Cookie 工具函数
 *
 * 统一设置/清理 Refresh Token 和 CSRF Token Cookie 的逻辑。
 * 将 Cookie 操作集中到工具函数中，只依赖最小 HTTP 响应接口，
 * 从而保证 @Res({ passthrough: true }) 与异常过滤器的兼容性。
 *
 * 安全要点：
 * - 生产（Secure）使用 `__Host-` 前缀：浏览器要求 Secure + Path=/ + 无 Domain，
 *   兄弟子域无法用 `Domain=example.com` 写入同名 Cookie，防会话固定与
 *   double-submit 绕过。
 *   注意：正因 `__Host-` 强制 Path=/，#46 提出的「refresh cookie 收窄到
 *   /auth」无法与之共存；Path 本身也不是安全边界（同源脚本照样能读），
 *   放弃 `__Host-` 反而更弱，因此保留 Path=/。
 * - 是否 Secure 不再由客户端可影响的 `X-Forwarded-Proto` 直接决定：生产环境
 *   一律 Secure（除非运维显式 COOKIE_SECURE=false），开发/测试才看 `req.secure`
 *   （由 Express 依据 trust proxy 计算）。
 */

import type { HttpResponseLike, SecureRequest } from "./http-context";

/** Cookie 基础名（不含 `__Host-` 前缀） */
export const AUTH_COOKIE_BASE_NAMES = {
  refreshToken: "refresh_token",
  csrfToken: "csrf_token",
} as const;

/** `__Host-` 前缀：浏览器要求 Secure + Path=/ + 无 Domain */
const HOST_COOKIE_PREFIX = "__Host-";

/** Cookie 配置常量 */
const REFRESH_TOKEN_MAX_AGE = 7 * 24 * 60 * 60 * 1000; // 7 天
const CSRF_TOKEN_MAX_AGE = 7 * 24 * 60 * 60 * 1000; // 7 天

/**
 * 是否启用 Secure 标志
 *
 * 判断顺序：
 * 1. 显式 `COOKIE_SECURE=true/false`（部署拓扑无法可靠传递协议时的运维开关）；
 * 2. 生产环境默认 Secure——认证 Cookie 必须 HTTPS，且不能把判断交给
 *    客户端可伪造的 `X-Forwarded-Proto`；
 * 3. 其余环境看 `req.secure`（Express 已经按 trust proxy 配置计算，
 *    未受信的客户端头不会生效），无请求对象时回退 false。
 *
 * 必须在调用时读取 NODE_ENV：esbuild 会把 import 提升到 main.ts 的
 * dotenv.config() 之前，模块初始化时缓存会导致 .env 中的 NODE_ENV 失效。
 */
export function isSecureRequest(req?: SecureRequest): boolean {
  const override = process.env["COOKIE_SECURE"]?.trim().toLowerCase();
  if (override === "true") return true;
  if (override === "false") return false;

  // 生产环境强制 Secure：明文 HTTP 下浏览器会直接丢弃 Secure Cookie，
  // 这正是期望的失败方式（生产必须强制 HTTPS）。需要明文内部部署时必须
  // 显式 COOKIE_SECURE=false，并自行承担会话被截获的风险。
  if (process.env["NODE_ENV"] === "production") return true;

  if (!req) return false;
  return req.secure ?? false;
}

/**
 * 计算本次响应用的认证 Cookie 名称与 Secure 属性
 *
 * 名称与 Secure 必须成对出现：`__Host-` 前缀在没有 Secure 时会被浏览器拒绝，
 * 读写两侧也必须用同一套规则，否则会「写进去、读不出来」。
 */
export function getAuthCookieConfig(req?: SecureRequest): {
  refreshToken: string;
  csrfToken: string;
  secure: boolean;
} {
  const secure = isSecureRequest(req);
  const prefix = secure ? HOST_COOKIE_PREFIX : "";
  return {
    refreshToken: `${prefix}${AUTH_COOKIE_BASE_NAMES.refreshToken}`,
    csrfToken: `${prefix}${AUTH_COOKIE_BASE_NAMES.csrfToken}`,
    secure,
  };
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
  res: HttpResponseLike,
  token: string,
  req?: SecureRequest,
): void {
  const { refreshToken: name, secure } = getAuthCookieConfig(req);
  res.cookie(name, token, {
    httpOnly: true,
    secure,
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
  res: HttpResponseLike,
  token: string,
  req?: SecureRequest,
): void {
  const { csrfToken: name, secure } = getAuthCookieConfig(req);
  res.cookie(name, token, {
    httpOnly: false,
    secure,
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
  res: HttpResponseLike,
  refreshToken: string,
  csrfToken: string,
  req?: SecureRequest,
): void {
  setRefreshTokenCookie(res, refreshToken, req);
  setCsrfTokenCookie(res, csrfToken, req);
}

/**
 * 清除认证 Cookie
 *
 * 在登出时调用，清除所有认证相关的 Cookie。
 *
 * 同时清理带 `__Host-` 前缀与旧的无前缀写法，并分别以 Secure / 非 Secure
 * 下发：浏览器按 name + domain + path 匹配删除，且拒绝用非 Secure 的
 * Set-Cookie 覆盖 Secure Cookie，只发一种会漏删另一种。
 * 明文 HTTP 响应里的 Secure 清理会被浏览器忽略——此时 Secure Cookie 本来
 * 也不会随请求发送，登出的服务端撤销由 Access Token 完成；要彻底避免
 * 残留会话，生产必须强制 HTTPS（见 SECURITY.md）。
 */
export function clearAuthCookies(
  res: HttpResponseLike,
  _req?: SecureRequest,
): void {
  for (const base of Object.values(AUTH_COOKIE_BASE_NAMES)) {
    // 历史/开发环境的无前缀 Cookie：两种 Secure 状态都要覆盖
    res.clearCookie(base, { path: "/", secure: false });
    res.clearCookie(base, { path: "/", secure: true });
    // __Host- 前缀只在 Secure 响应中有效，非 Secure 写法必然被浏览器拒绝
    res.clearCookie(`${HOST_COOKIE_PREFIX}${base}`, { path: "/", secure: true });
  }
}
