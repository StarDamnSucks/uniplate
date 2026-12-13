/**
 * @file 敏感字段脱敏工具
 *
 * 提供统一的敏感字段递归脱敏能力，用于操作日志记录时保护用户隐私。
 * 从 OperationLogInterceptor 中提取，消除拦截器中的复杂业务逻辑，
 * 使其可独立测试和复用。
 *
 * 支持两种脱敏模式：
 * 1. 完全脱敏：password、token、secret 等 → '***'
 * 2. 部分脱敏：phone、email、idCard 等 → 保留首尾字符
 */

/**
 * 完全脱敏字段列表：值将整体替换为 '***'
 *
 * 匹配规则：字段名大小写不敏感，支持部分匹配（如 "token" 会匹配 "refreshToken"）
 */
const FULL_MASK_FIELDS = [
  "password",
  "token",
  "secret",
  "credit_card",
  "cvv",
  "authorization",
  "refresh_token",
  "api_key",
  "accesstoken",
  "refreshtoken",
  "refreshtokenhash",
  "apikey",
  "csrftoken",
  "x-csrf-token",
  "x-xsrf-token",
] as const;

/** 部分脱敏函数类型 */
type PartialMaskFn = (value: string) => string;

/**
 * 部分脱敏字段映射：字段名 → 脱敏函数
 *
 * 字段名匹配规则：字段名统一小写后做子串匹配。这里的键必须是小写：
 * 入参 key 已 lower-case，camelCase 键（如 idCard）永远匹配不上，
 * 会让部分脱敏规则静默失效。
 */
const PARTIAL_MASK_FIELDS: Record<string, PartialMaskFn> = {
  phone: (v) => partialMask(v, 3, 4),
  phonenumber: (v) => partialMask(v, 3, 4),
  email: (v) => maskEmail(v),
  idcard: (v) => partialMask(v, 4, 4),
  idnumber: (v) => partialMask(v, 4, 4),
  bankcard: (v) => partialMask(v, 4, 4),
  bankcardno: (v) => partialMask(v, 4, 4),
};

/** 最大递归深度，防止循环引用 */
const MAX_DEPTH = 5;

/**
 * 对对象中的敏感字段进行递归脱敏处理
 *
 * @param body - 待处理的任意数据
 * @param depth - 当前递归深度（内部使用），外部调用无需传入
 * @returns 脱敏后的数据副本
 *
 * @example
 * ```typescript
 * const masked = maskSensitiveFields({ password: "123456", email: "test@example.com" });
 * // { password: "***", email: "t****@example.com" }
 * ```
 */
export function maskSensitiveFields(body: unknown, depth = 0): unknown {
  if (!body || typeof body !== "object") {
    return body;
  }

  // 防止循环引用导致无限递归
  if (depth > MAX_DEPTH) {
    return "***";
  }

  if (Array.isArray(body)) {
    return body.map((item) => maskSensitiveFields(item, depth + 1));
  }

  const masked: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
    const keyLower = key.toLowerCase();

    // 完全脱敏
    if (matchFullMask(keyLower)) {
      masked[key] = "***";
      continue;
    }

    // 部分脱敏（仅对字符串值生效）
    const partialMaskFn = matchPartialMask(keyLower);
    if (partialMaskFn && typeof value === "string") {
      masked[key] = partialMaskFn(value);
      continue;
    }

    // 递归处理嵌套对象
    if (typeof value === "object" && value !== null) {
      masked[key] = maskSensitiveFields(value, depth + 1);
    } else {
      masked[key] = value;
    }
  }

  return masked;
}

/**
 * 匹配完全脱敏字段
 *
 * 两侧都转小写，避免将来往白名单里加 camelCase 键时静默失效。
 */
function matchFullMask(keyLower: string): boolean {
  return FULL_MASK_FIELDS.some((field) =>
    keyLower.includes(field.toLowerCase()),
  );
}

/**
 * 匹配部分脱敏字段，返回对应的脱敏函数
 *
 * 同上：白名单键统一按小写比较。
 */
function matchPartialMask(keyLower: string): PartialMaskFn | undefined {
  return Object.entries(PARTIAL_MASK_FIELDS).find(([field]) =>
    keyLower.includes(field.toLowerCase()),
  )?.[1];
}

/**
 * 部分脱敏：保留前 prefixLen 和后 suffixLen 位字符，中间替换为 ****
 *
 * @param value - 原始字符串
 * @param prefixLen - 保留前缀长度
 * @param suffixLen - 保留后缀长度
 * @returns 脱敏后的字符串
 *
 * @example
 * ```typescript
 * partialMask("13800138000", 3, 4) // "138****8000"
 * ```
 */
function partialMask(
  value: string,
  prefixLen: number,
  suffixLen: number,
): string {
  if (!value || value.length <= prefixLen + suffixLen) {
    return value;
  }
  const prefix = value.slice(0, prefixLen);
  const suffix = value.slice(-suffixLen);
  return `${prefix}****${suffix}`;
}

/**
 * 邮箱脱敏：保留首字符和域名，@前部分用 **** 替换
 *
 * @param email - 邮箱地址
 * @returns 脱敏后的邮箱
 *
 * @example
 * ```typescript
 * maskEmail("test@example.com") // "t****@example.com"
 * ```
 */
function maskEmail(email: string): string {
  if (!email || !email.includes("@")) return email;
  const [local, domain] = email.split("@");
  if (local.length <= 1) return `*@${domain}`;
  return `${local[0]}****@${domain}`;
}

/**
 * 安全序列化：处理循环引用和不可序列化对象
 *
 * 自动将 BigInt 转换为字符串，遇循环引用替换为 "[Circular]"，
 * 超长字符串截断到 2000 字符并添加 "..." 后缀。
 *
 * @param obj - 待序列化对象
 * @param maxLength - 最大长度限制，默认 2000
 * @returns 处理后的 JSON 字符串
 */
export function safeStringify(obj: unknown, maxLength = 2000): string {
  try {
    const seen = new WeakSet();
    const jsonStr = JSON.stringify(obj, (_key, value) => {
      if (typeof value === "bigint") return value.toString();
      if (typeof value === "object" && value !== null) {
        if (seen.has(value)) return "[Circular]";
        seen.add(value);
      }
      return value;
    });

    // undefined/function/symbol 序列化结果为 undefined，直接返回空串避免后续报错
    if (jsonStr === undefined) {
      return "";
    }

    if (jsonStr.length > maxLength) {
      return jsonStr.substring(0, maxLength - 3) + "...";
    }

    return jsonStr;
  } catch {
    return "[Unserializable]";
  }
}
