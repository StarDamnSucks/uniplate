/**
 * @file CORS 来源解析
 *
 * `main.ts` 的 CORS 配置与 `AuthController` 的登录/刷新/登出来源校验都必须基于
 * 同一份来源列表。此前控制器直接读 `process.env.CORS_ORIGIN`，而 env.ts 的
 * 默认值只作用于校验后的对象、不回写 process.env —— 未显式设置该变量时
 * `allowed.length === 0` 会让来源校验静默关闭。这里把默认值集中到一处。
 */

/** 未配置 CORS_ORIGIN 时使用的默认来源（与 env.ts schema 保持一致） */
export const DEFAULT_CORS_ORIGIN = "http://localhost:8081";

/**
 * CORS 预检允许的请求头。
 *
 * - `X-CSRF-Token`：refresh 使用 double-submit，跨域前端必须能带上 CSRF token；
 * - `X-Request-Id`：允许客户端透传排障 ID，服务端日志与错误体会复用它。
 * - `Idempotency-Key`：创建类接口的可选幂等键。
 */
export const CORS_ALLOWED_HEADERS = [
  "Content-Type",
  "Authorization",
  "X-CSRF-Token",
  "X-Request-Id",
  "Idempotency-Key",
];

/**
 * CORS 暴露给前端的响应头。
 *
 * 不暴露时浏览器会拦截跨域读取，前端就看不到 `X-Request-Id`，
 * 无法把页面上的报错与服务端日志对上。
 */
export const CORS_EXPOSED_HEADERS = ["X-Request-Id"];

/**
 * 解析逗号分隔的 CORS 来源列表
 *
 * @param raw - 原始配置值；为空时回退到默认来源
 * @returns 去空白后的来源数组（不会为空；`*` 表示允许任意来源）
 */
export function resolveCorsOrigins(raw?: string | null): string[] {
  const source = raw?.trim() ? raw : DEFAULT_CORS_ORIGIN;
  return source
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * 从 Origin 头中取出 host（含端口）
 *
 * 只比较 host 而不比较 scheme：反向代理未透传 `X-Forwarded-Proto` 时
 * Express 的 `req.secure` 可能为 false，按 scheme 比较会把合法的 https
 * 同源请求误判成跨站。
 *
 * @param origin - `Origin` 头原始值
 * @returns host 字符串；值为 `null`/`"null"`/非法 URL 时返回 null
 */
export function normalizeOriginHost(origin?: string | null): string | null {
  if (!origin || origin === "null") return null;
  try {
    return new URL(origin).host || null;
  } catch {
    return null;
  }
}

/**
 * 归一化完整来源（scheme + host + port）
 *
 * 与只比较 host 不同，`http://admin.example` 与 `https://admin.example`
 * 会得到不同结果：同源判断不能用 HTTP 页面借 HTTPS 白名单。
 *
 * @param origin - 来源原始值
 * @returns 规范化后的 origin；值为 `null`/`"null"`/非法 URL 时返回 null
 */
export function normalizeOrigin(origin?: string | null): string | null {
  if (!origin || origin === "null") return null;
  try {
    return new URL(origin).origin;
  } catch {
    return null;
  }
}

/** 回环地址（含端口）判断，用于非生产环境的 Swagger 自测 */
function isLoopbackHost(host: string): boolean {
  const hostname = host.startsWith("[")
    ? host.slice(1, host.indexOf("]"))
    : (host.split(":")[0] ?? "");
  return (
    hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1"
  );
}

/**
 * 判断请求来源是否可信
 *
 * 规则（从严到宽）：
 * 1. 配置了 `*` → 全部放行（与 CORS 配置一致；env.ts 已禁止带 credentials 的通配符）；
 * 2. `Origin` 按完整来源（scheme + host + port）命中 `CORS_ORIGIN` 列表 → 放行；
 * 3. 同源请求（`Origin.host === Host`）且 host 是回环地址
 *    （`localhost`/`127.0.0.1`/`::1`）。
 *
 * 关键点：**不能仅凭 `Origin.host === Host` 就放行**。DNS rebinding 场景下
 * 攻击者域名解析到本机 IP，浏览器会同时发送 `Host: evil.example` 与
 * `Origin: http://evil.example`，两者相等；因此同源必须再校验 host 是
 * 已知来源或回环地址。回环豁免用于 Swagger Try it out 与本地 docker run。
 * 同源比较同样必须带上 scheme：`Origin: http://admin.example` 与
 * `CORS_ORIGIN=https://admin.example` 虽然 host 相同，也不能互相借用白名单。
 *
 * 非浏览器客户端（无 `Origin`）不受影响，返回 true。
 *
 * @param origin - `Origin` 请求头
 * @param host - `Host` 请求头
 * @param rawCorsOrigin - `CORS_ORIGIN` 原始配置
 */
export function isTrustedRequestOrigin(
  origin: string | undefined,
  host: string | undefined,
  rawCorsOrigin: string | undefined,
): boolean {
  if (!origin) return true;
  const allowed = resolveCorsOrigins(rawCorsOrigin);
  if (allowed.includes("*")) return true;

  const normalizedOrigin = normalizeOrigin(origin);
  if (!normalizedOrigin) return false;

  // 白名单按完整来源比较：scheme/端口不同即视为不同源，
  // 避免 `Origin: http://admin.example` 命中 `https://admin.example`。
  const allowedOrigins = new Set(
    allowed
      .map((item) => normalizeOrigin(item))
      .filter((item): item is string => Boolean(item)),
  );
  if (allowedOrigins.has(normalizedOrigin)) return true;

  const originHost = normalizeOriginHost(origin);
  if (!originHost || !host || originHost !== host) return false;

  // 回环地址在所有环境都放行：浏览器无法把请求 Host 伪造成 localhost，
  // 因此这不构成 DNS rebinding 通道；它保证 Swagger Try it out 与
  // `docker run -p 127.0.0.1:8080:8080` 场景可用。
  return isLoopbackHost(host);
}
