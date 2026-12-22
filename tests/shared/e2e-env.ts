/**
 * @file E2E 套件共享环境配置
 *
 * 所有 Playwright 配置与 spec 统一从这里读取端口、地址和管理员凭据，
 * 避免各处硬编码 8080/8081 与 admin/admin123。
 */
import { E2E_DATABASE_URL } from "./e2e-database";
import { assertTestRedisUrl, resolveE2eRedisUrl } from "./e2e-target.mjs";

/** E2E API 端口，可由 E2E_API_PORT 覆盖 */
export const E2E_API_PORT = Number(process.env["E2E_API_PORT"]) || 8080;

/** E2E Web 端口，可由 E2E_WEB_PORT 覆盖 */
export const E2E_WEB_PORT = Number(process.env["E2E_WEB_PORT"]) || 8081;

/** API 直连地址（不带 /api 前缀） */
export const E2E_API_URL =
  process.env["E2E_API_URL"] ?? `http://localhost:${E2E_API_PORT}`;

/** Web 前端地址 */
export const E2E_WEB_URL =
  process.env["E2E_WEB_URL"] ?? `http://localhost:${E2E_WEB_PORT}`;

/**
 * 测试专用 Redis 逻辑库，避免与开发环境 db0 的菜单/权限缓存串用。
 * 只读取 E2E_REDIS_URL，禁止回退到业务 REDIS_URL，避免误连/误清开发或生产库；
 * 模块加载时校验 db0/远程守卫。
 */
export const E2E_REDIS_URL = assertTestRedisUrl(resolveE2eRedisUrl());

/** 管理员用户名 */
export const E2E_ADMIN_USERNAME = process.env["E2E_ADMIN_USERNAME"] ?? "admin";

/** 管理员密码，优先使用 seed 注入的 SEED_ADMIN_PASSWORD */
export const E2E_ADMIN_PASSWORD =
  process.env["SEED_ADMIN_PASSWORD"] ??
  process.env["E2E_ADMIN_PASSWORD"] ??
  "admin123";

/**
 * E2E 固定 JWT 密钥
 *
 * 用于安全测试签发「真实过期」的 Token；必须与 API webServer 注入的
 * JWT_SECRET 一致，且满足生产校验的长度要求。
 */
export const E2E_JWT_SECRET =
  process.env["E2E_JWT_SECRET"] ?? "e2e-playwright-jwt-secret-0123456789abcdef";

/** Web Vitals 性能套件读取 /metrics 的测试专用 Token */
export const WEB_VITALS_METRICS_TOKEN = "web-vitals-perf-token";

/**
 * 构建启动 API 的统一环境变量
 *
 * 5 个 Playwright 套件共用，避免各自手写 env 时漏掉 JWT_SECRET。
 *
 * @param {{ port: number, corsOrigin: string }} options
 * @returns {Record<string, string>}
 */
export function buildApiEnv({
  port,
  corsOrigin,
}: {
  port: number;
  corsOrigin: string;
}): Record<string, string> {
  return {
    NODE_ENV: "test",
    DATABASE_URL: E2E_DATABASE_URL,
    THROTTLE_ENABLED: "false",
    // 日志保留期用例按 7 天构造数据；与 integration 配置保持一致
    LOG_RETENTION_DAYS: "7",
    PORT: String(port),
    CORS_ORIGIN: corsOrigin,
    REDIS_URL: E2E_REDIS_URL,
    JWT_SECRET: E2E_JWT_SECRET,
  };
}
