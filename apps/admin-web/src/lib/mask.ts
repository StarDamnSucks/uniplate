/**
 * @file 敏感信息掩码工具
 *
 * 管理端列表默认只展示掩码后的手机号、邮箱与 IP，避免截图或肩窥直接
 * 泄露 PII；完整值由用户显式展开（见 SensitiveValue 组件）。
 */

/** 可掩码的敏感信息类型 */
export type MaskKind = "phone" | "email" | "ip" | "generic";

/** 掩码占位符 */
const MASK = "****";

/** 空值占位符（与列表其他空字段一致） */
const EMPTY_PLACEHOLDER = "-";

/**
 * 通用掩码：保留首尾字符，长度不足时整体打码
 *
 * @param value - 原始文本
 * @returns 掩码文本
 */
function maskGeneric(value: string): string {
  if (value.length <= 2) return MASK;
  return `${value[0]}${MASK}${value[value.length - 1]}`;
}

/**
 * 手机号掩码：保留前 3 位与后 4 位
 *
 * @example maskPhone("13800138000") // "138****8000"
 */
export function maskPhone(value: string): string {
  if (value.length <= 7) return MASK;
  return `${value.slice(0, 3)}${MASK}${value.slice(-4)}`;
}

/**
 * 邮箱掩码：保留用户名首字符与完整域名
 *
 * @example maskEmail("alice@example.com") // "a***@example.com"
 */
export function maskEmail(value: string): string {
  const at = value.lastIndexOf("@");
  if (at <= 0 || at === value.length - 1) return maskGeneric(value);
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  return `${local[0]}***@${domain}`;
}

/**
 * IP 掩码
 *
 * - IPv4 保留前两段：`192.168.1.10` → `192.168.*.*`
 * - IPv6 保留前两组：`2001:db8::1` → `2001:db8:*`
 * - 其他形式走通用掩码
 *
 * @example maskIp("192.168.1.10") // "192.168.*.*"
 */
export function maskIp(value: string): string {
  const ipv4 = value.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) return `${ipv4[1]}.${ipv4[2]}.*.*`;

  if (value.includes(":")) {
    const groups = value.split(":").filter(Boolean);
    if (groups.length >= 2) return `${groups[0]}:${groups[1]}:*`;
  }

  return maskGeneric(value);
}

/**
 * 按类型掩码敏感信息
 *
 * 空值统一返回 `-`，与列表其他空字段的展示保持一致。
 *
 * @param value - 原始值
 * @param kind - 掩码类型，默认 generic
 * @returns 掩码文本或空值占位符
 */
export function maskValue(
  value: string | null | undefined,
  kind: MaskKind = "generic",
): string {
  const text = value?.trim();
  if (!text) return EMPTY_PLACEHOLDER;
  // 服务端已掩码的值保持不变，避免兜底掩码二次变形
  if (text.includes("*")) return text;

  switch (kind) {
    case "phone":
      return maskPhone(text);
    case "email":
      return maskEmail(text);
    case "ip":
      return maskIp(text);
    default:
      return maskGeneric(text);
  }
}
