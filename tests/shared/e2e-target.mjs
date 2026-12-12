/**
 * @file E2E 测试目标守卫
 *
 * 纯函数、无依赖，供 `scripts/e2e-reset.mjs` 与 `tests/shared/e2e-database.ts`
 * 共用。`CI=1` 不再改变数据库选择；远程库/Redis db0 必须显式放行。
 */

/** 默认 E2E 数据库 */
export const DEFAULT_E2E_DATABASE_URL =
  "postgresql://user:password@localhost:5432/uniplate_e2e?schema=public";

/** 默认 E2E Redis 逻辑库（db1，避开开发库 db0） */
export const DEFAULT_E2E_REDIS_URL = "redis://localhost:6379/1";

const LOCAL_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "::1",
  "[::1]",
  "0.0.0.0",
]);

/**
 * 隐藏连接串中的密码，避免日志泄露
 *
 * @param {string | undefined} value
 * @returns {string}
 */
export function maskUrl(value) {
  if (!value) return "(未设置)";
  try {
    const url = new URL(value);
    if (url.password) url.password = "***";
    return url.toString();
  } catch {
    return "(无效连接串)";
  }
}

/** 解析 URL；失败时不把原始连接串（可能含密码）带进错误消息 */
function parseUrl(value, label) {
  try {
    return new URL(value);
  } catch {
    throw new Error(`${label} 不是合法 URL`);
  }
}

/**
 * 解析 E2E 数据库连接串。
 *
 * 只认 E2E_DATABASE_URL；`CI=1` 下若只有 DATABASE_URL 则显式失败，
 * 避免下游 CI 静默用错库。
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function resolveE2eDatabaseUrl(env = process.env) {
  if (env.CI && env.DATABASE_URL && !env.E2E_DATABASE_URL) {
    throw new Error(
      "CI 下必须显式设置 E2E_DATABASE_URL；DATABASE_URL 不再被 E2E 使用。",
    );
  }
  return env.E2E_DATABASE_URL ?? DEFAULT_E2E_DATABASE_URL;
}

/**
 * 解析 E2E Redis 连接串。
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function resolveE2eRedisUrl(env = process.env) {
  return env.E2E_REDIS_URL ?? DEFAULT_E2E_REDIS_URL;
}

/**
 * 校验数据库连接串指向测试库。
 *
 * @param {string} url
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ databaseUrl: string, databaseName: string }}
 */
export function assertTestDatabaseUrl(url, env = process.env) {
  const parsed = parseUrl(url, "E2E_DATABASE_URL");
  const databaseName = parsed.pathname.replace(/^\//, "");

  if (!/^(uniplate_)?(e2e|itest|test)(_|$)/i.test(databaseName)) {
    throw new Error(
      `拒绝重置非测试数据库 "${databaseName}"。请检查 E2E_DATABASE_URL。`,
    );
  }

  if (!/^[A-Za-z0-9_]+$/.test(databaseName)) {
    throw new Error(`非法数据库名: ${databaseName}`);
  }

  if (
    !LOCAL_HOSTS.has(parsed.hostname) &&
    env.E2E_ALLOW_REMOTE_DB !== "1"
  ) {
    throw new Error(
      `拒绝重置远程数据库主机 "${parsed.hostname}"。如确需重置远程测试库，请设置 E2E_ALLOW_REMOTE_DB=1。`,
    );
  }

  // Prisma 允许 `?host=` 覆盖实际连接主机；只校验 authority 会被绕过。
  for (const host of parsed.searchParams.getAll("host")) {
    if (host.startsWith("/")) continue; // Unix socket
    if (!LOCAL_HOSTS.has(host) && env.E2E_ALLOW_REMOTE_DB !== "1") {
      throw new Error(
        `拒绝重置远程数据库主机 "${host}"。如确需重置远程测试库，请设置 E2E_ALLOW_REMOTE_DB=1。`,
      );
    }
  }

  const socket = parsed.searchParams.get("socket");
  if (socket && !socket.startsWith("/")) {
    throw new Error(`非法 socket 路径: ${socket}`);
  }

  return { databaseUrl: url, databaseName };
}

/**
 * 校验 Redis 连接串指向测试逻辑库。
 *
 * @param {string} url
 * @param {Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function assertTestRedisUrl(url, env = process.env) {
  const parsed = parseUrl(url, "E2E_REDIS_URL");
  const rawDb = parsed.pathname.replace(/^\//, "");
  const redisDb = rawDb === "" ? 0 : Number(rawDb);

  if (!Number.isInteger(redisDb) || redisDb < 0) {
    throw new Error(`非法 Redis 逻辑库: ${rawDb}`);
  }

  if (redisDb === 0 && env.E2E_ALLOW_REDIS_DB0 !== "1") {
    throw new Error(
      "拒绝在 Redis db0 上执行 FLUSHDB。请设置 E2E_REDIS_URL 指向测试逻辑库（如 redis://localhost:6379/1），" +
        "确需使用 db0 时显式设置 E2E_ALLOW_REDIS_DB0=1。",
    );
  }

  if (
    !LOCAL_HOSTS.has(parsed.hostname) &&
    env.E2E_ALLOW_REMOTE_REDIS !== "1"
  ) {
    throw new Error(
      `拒绝在非本机 Redis（${parsed.hostname}）上执行 FLUSHDB。如确需使用远程测试实例，请设置 E2E_ALLOW_REMOTE_REDIS=1。`,
    );
  }

  return url;
}
