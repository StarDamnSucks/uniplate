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

import { isSensitiveKey } from "../constants/sensitive-keys";

/**
 * 部分脱敏函数类型
 *
 * maxLength 用于限制输出长度：传入时允许实现只读取构造脱敏结果所需的字符，
 * 避免为了最终会被截断的内容先构造完整字符串。
 */
type PartialMaskFn = (value: string, maxLength?: number) => string;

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
  mobile: (v) => partialMask(v, 3, 4),
  tel: (v) => partialMask(v, 3, 4),
  email: (v, maxLength) => maskEmail(v, maxLength),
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

    // 完全脱敏：键清单与自由文本脱敏共用，见 sensitive-keys.ts
    if (isSensitiveKey(key)) {
      masked[key] = "***";
      continue;
    }

    // 部分脱敏：标量（含数字）先转字符串，数组逐元素脱敏
    const partialMaskFn = matchPartialMask(keyLower);
    if (partialMaskFn) {
      masked[key] = maskPartialValue(value, partialMaskFn, depth + 1);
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
 * 对命中部分脱敏键的值脱敏
 *
 * 标量先转成字符串再按对应规则打码，避免数字手机号原样落库；
 * 数组逐元素递归处理（含嵌套数组），对象元素继续按字段名递归脱敏。
 *
 * @param value - 原始字段值
 * @param maskFn - 命中的部分脱敏函数
 * @param depth - 当前递归深度
 * @returns 脱敏后的值
 */
function maskPartialValue(
  value: unknown,
  maskFn: PartialMaskFn,
  depth: number,
): unknown {
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === "string") {
    return maskFn(value);
  }
  if (
    typeof value === "number" ||
    typeof value === "bigint" ||
    typeof value === "boolean"
  ) {
    return maskFn(String(value));
  }
  if (depth > MAX_DEPTH) {
    return "***";
  }
  if (Array.isArray(value)) {
    return value.map((item) => maskPartialValue(item, maskFn, depth + 1));
  }
  if (typeof value === "object") {
    return maskSensitiveFields(value, depth);
  }
  return value;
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
 * @param maxLength - 最大输出长度；超长时只保留脱敏结果的前缀
 * @returns 脱敏后的邮箱
 *
 * @example
 * ```typescript
 * maskEmail("test@example.com") // "t****@example.com"
 * ```
 */
function maskEmail(
  email: string,
  maxLength = Number.POSITIVE_INFINITY,
): string {
  if (!email) return email;
  const at = email.indexOf("@");
  if (at === -1) {
    return email.length > maxLength ? email.slice(0, maxLength) : email;
  }

  // 与 split("@") 解构前两段的既有语义一致：域名在第二个 @ 处截断
  const secondAt = email.indexOf("@", at + 1);
  const domainEnd = secondAt === -1 ? email.length : secondAt;
  // 先构造脱敏前缀，再按 maxLength 只截取需要保留的域名部分
  const prefix = at <= 1 ? "*@" : `${email.slice(0, 1)}****@`;
  const room = Math.max(0, maxLength - prefix.length);
  const domainLength = domainEnd - at - 1;
  const domain = email.slice(at + 1, at + 1 + Math.min(room, domainLength));
  const masked = prefix + domain;
  return masked.length > maxLength ? masked.slice(0, maxLength) : masked;
}

/** 脱敏拷贝的字符预算状态（按字符计，包含键名与 JSON 结构开销） */
interface MaskBudgetState {
  remaining: number;
}

/**
 * 从预算中扣除字符数，最小扣到 0
 *
 * @param state - 预算状态
 * @param cost - 本次扣除的字符数
 */
function spendMaskBudget(state: MaskBudgetState, cost: number): void {
  state.remaining = Math.max(0, state.remaining - cost);
}

/**
 * 在字符预算内对敏感字段做脱敏拷贝
 *
 * 与 {@link maskSensitiveFields} 的落库格式一致，但只复制预算内的内容，
 * 使单条日志的成本与预算成正比、与原始 payload 大小无关。规则：
 * - 敏感键直接替换为 `***`，不读取、不复制原始大值
 * - 部分脱敏字段先对原值脱敏，再按剩余预算截断脱敏结果
 * - 超长字符串保留前缀；超长数组/对象在预算耗尽时丢弃后续元素/字段
 * - 深度上限、数组/对象结构、BigInt 与循环引用的序列化语义与全量脱敏一致
 *
 * 预算只用于限制拷贝与遍历量；调用方仍需按展示上限再次截断序列化结果。
 *
 * @param body - 待处理的任意数据
 * @param maxLength - 字符预算，必须是非负有限数
 * @returns 预算内的脱敏数据副本
 */
export function maskSensitiveFieldsWithinBudget(
  body: unknown,
  maxLength: number,
): unknown {
  if (!Number.isFinite(maxLength) || maxLength < 0) {
    throw new RangeError("maxLength 必须是非负有限数");
  }
  return boundedMaskValue(body, 0, { remaining: Math.floor(maxLength) });
}

/**
 * 预算内的脱敏拷贝入口
 *
 * @param value - 当前值
 * @param depth - 当前递归深度
 * @param state - 共享预算状态
 * @param partialMask - 当前字段命中的部分脱敏函数
 * @returns 脱敏后的副本
 */
function boundedMaskValue(
  value: unknown,
  depth: number,
  state: MaskBudgetState,
  partialMask?: PartialMaskFn,
): unknown {
  if (!value || typeof value !== "object") {
    return boundedMaskScalar(value, state, partialMask);
  }

  if (depth > MAX_DEPTH) {
    spendMaskBudget(state, 5);
    return "***";
  }

  if (Array.isArray(value)) {
    return boundedMaskArray(value, depth, state, partialMask);
  }

  // 与 maskSensitiveFields 一致：进入对象字段后不继承外层的部分脱敏函数
  return boundedMaskObject(value as Record<string, unknown>, depth, state);
}

/**
 * 预算内的标量脱敏拷贝
 *
 * @param value - 标量值
 * @param state - 共享预算状态
 * @param partialMask - 当前字段命中的部分脱敏函数
 * @returns 脱敏或裁剪后的标量
 */
function boundedMaskScalar(
  value: unknown,
  state: MaskBudgetState,
  partialMask?: PartialMaskFn,
): unknown {
  if (partialMask) {
    if (value === null || value === undefined) {
      spendMaskBudget(state, 4);
      return value;
    }
    if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "bigint" ||
      typeof value === "boolean"
    ) {
      const room = Math.max(0, state.remaining - 2);
      const masked = partialMask(String(value), room);
      // 先脱敏再截断：只裁剪脱敏后的结果，不裁剪原始敏感值
      const kept = masked.length > room ? masked.slice(0, room) : masked;
      spendMaskBudget(state, kept.length + 2);
      return kept;
    }
    spendMaskBudget(state, 4);
    return value;
  }

  if (typeof value === "string") {
    const room = Math.max(0, state.remaining - 2);
    if (value.length <= room) {
      spendMaskBudget(state, value.length + 2);
      return value;
    }
    spendMaskBudget(state, room + 2);
    return value.slice(0, room);
  }
  if (typeof value === "bigint") {
    spendMaskBudget(state, String(value).length + 2);
    return value;
  }
  if (typeof value === "number") {
    spendMaskBudget(state, String(value).length);
    return value;
  }
  spendMaskBudget(state, 4);
  return value;
}

/**
 * 预算内的数组脱敏拷贝
 *
 * @param value - 数组
 * @param depth - 当前递归深度
 * @param state - 共享预算状态
 * @param partialMask - 当前字段命中的部分脱敏函数（数组元素沿用）
 * @returns 预算内的新数组
 */
function boundedMaskArray(
  value: readonly unknown[],
  depth: number,
  state: MaskBudgetState,
  partialMask?: PartialMaskFn,
): unknown[] {
  spendMaskBudget(state, 2);
  const result: unknown[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const separator = result.length > 0 ? 1 : 0;
    // 至少给下一个元素留出容纳最小标量的空间，预算耗尽即停止遍历
    if (state.remaining <= separator + 1) break;
    spendMaskBudget(state, separator);
    result.push(boundedMaskValue(value[index], depth + 1, state, partialMask));
  }
  return result;
}

/**
 * 预算内的对象脱敏拷贝
 *
 * @param value - 对象
 * @param depth - 当前递归深度
 * @param state - 共享预算状态
 * @returns 预算内的新对象
 */
function boundedMaskObject(
  value: Record<string, unknown>,
  depth: number,
  state: MaskBudgetState,
): Record<string, unknown> {
  spendMaskBudget(state, 2);
  const result: Record<string, unknown> = {};
  let included = 0;

  for (const key in value) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
    const separator = included > 0 ? 1 : 0;
    const keyCost = key.length + 3; // 引号与冒号

    // 键名本身都放不下时直接停止：不读取该键对应的值，也不再对超长键做归一化
    if (keyCost + separator > state.remaining) break;

    if (isSensitiveKey(key)) {
      const cost = keyCost + separator + 5; // "***"
      if (cost > state.remaining) break;
      spendMaskBudget(state, cost);
      result[key] = "***";
      included += 1;
      continue;
    }

    const child = value[key];
    // JSON.stringify 在对象中会省略这些值，不复制也不占预算
    if (
      child === undefined ||
      typeof child === "function" ||
      typeof child === "symbol"
    ) {
      continue;
    }

    // 值至少还需要 2 个字符（空字符串或空容器）；放不下就按前缀舍弃后续字段
    if (keyCost + separator + 2 > state.remaining) break;
    spendMaskBudget(state, keyCost + separator);
    const partialMask = matchPartialMask(key.toLowerCase());
    result[key] = boundedMaskValue(child, depth + 1, state, partialMask);
    included += 1;
  }

  return result;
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
    const seen = new WeakSet<object>();
    const jsonStr = JSON.stringify(
      obj,
      (_key: string, value: unknown): unknown => {
        if (typeof value === "bigint") return value.toString();
        if (typeof value === "object" && value !== null) {
          if (seen.has(value)) return "[Circular]";
          seen.add(value);
        }
        return value;
      },
    );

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
