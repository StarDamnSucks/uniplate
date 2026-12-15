/**
 * @file 敏感键名单一清单
 *
 * 结构化数据脱敏（maskSensitiveFields）与自由文本脱敏（sanitizeErrorText）
 * 共用同一份键名，避免两处白名单漂移：一处补了 cookie/openid/pwd，
 * 另一处却仍是旧口径。
 *
 * 匹配规则：大小写不敏感，忽略 `_` / `-` 分隔符，按子串命中。
 */

/**
 * 需要整体打码的敏感键名
 *
 * 包含凭据、会话 Cookie、第三方身份标识（openid/unionid）等：
 * 这些值一旦落进日志或错误文本，就无法再区分「调试信息」与「泄露」。
 */
export const SENSITIVE_KEY_NAMES = [
  "password",
  "passwd",
  "pwd",
  "token",
  "secret",
  "credit_card",
  "cvv",
  "authorization",
  "refresh_token",
  "api_key",
  "csrf_token",
  "xsrf_token",
  "cookie",
  "openid",
  "unionid",
  "private_key",
] as const;

/**
 * 归一化键名：转小写并去掉分隔符
 *
 * 这样 `private_key`、`privateKey`、`PRIVATE-KEY` 都归一为 `privatekey`。
 *
 * @param key - 原始键名
 * @returns 归一化后的键名
 */
export function normalizeSensitiveKey(key: string): string {
  return key.toLowerCase().replace(/[_-]/g, "");
}

/** 归一化并去重后的敏感键集合 */
const NORMALIZED_SENSITIVE_KEYS = [
  ...new Set(SENSITIVE_KEY_NAMES.map(normalizeSensitiveKey)),
];

/**
 * 判断字段名是否命中敏感键清单
 *
 * 保持子串匹配语义：`refreshTokenHash` 会被 `token` 命中。
 *
 * @param key - 字段名
 * @returns 是否敏感
 */
export function isSensitiveKey(key: string): boolean {
  const normalized = normalizeSensitiveKey(key);
  return NORMALIZED_SENSITIVE_KEYS.some((sensitive) =>
    normalized.includes(sensitive),
  );
}

/**
 * 构建自由文本中 `key=value` / `key: value` 的敏感键匹配正则
 *
 * 从同一份 {@link SENSITIVE_KEY_NAMES} 派生，分隔符写成可选的
 * `[_-]?`，因此 `private_key=...` 与 `privateKey: ...` 都能命中。
 * 每次返回新实例，避免带 `g` 标志的正则在多次调用间共享 `lastIndex`。
 *
 * @returns 大小写不敏感的全局正则，捕获组 1 为命中的键名
 */
export function buildSensitiveKeyValuePattern(): RegExp {
  const alternatives = [
    ...new Set(
      SENSITIVE_KEY_NAMES.map((name) =>
        name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/[_-]+/g, "[_-]?"),
      ),
    ),
  ]
    .sort((a, b) => b.length - a.length)
    .join("|");

  return new RegExp(`(${alternatives})\\s*[:=]\\s*\\S+`, "gi");
}
