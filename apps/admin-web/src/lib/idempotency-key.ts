/**
 * @file 创建请求幂等键工具
 *
 * 每次逻辑创建（同一表单内容）生成一个 1-128 字符的可见 ASCII key；
 * 失败重试时沿用同一 key，服务端在 24h 内据此去重并重放首次响应。
 */

/**
 * 生成幂等键
 *
 * 优先使用 Web Crypto `randomUUID()`；非安全上下文缺少该 API 时用
 * `getRandomValues` 生成 128 位十六进制，仍不可用时退化为时间 + 随机数。
 */
export function createIdempotencyKey(): string {
  if (typeof crypto !== "undefined") {
    if (typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
    if (typeof crypto.getRandomValues === "function") {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      return Array.from(bytes, (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");
    }
  }
  return `idem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

/** 递归规范化对象键顺序，避免仅键顺序变化被判定为新请求 */
function normalizeForFingerprint(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeForFingerprint);
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      sorted[key] = normalizeForFingerprint(record[key]);
    }
    return sorted;
  }
  return value;
}

/**
 * 生成表单值指纹，用于判断重试时内容是否变化
 *
 * 内容一致时复用同一幂等键；内容变化后必须生成新 key，
 * 否则服务端会按「同一 key 不同请求体」返回 409。
 */
export function fingerprintSubmitValues(values: unknown): string {
  return JSON.stringify(normalizeForFingerprint(values)) ?? "null";
}
