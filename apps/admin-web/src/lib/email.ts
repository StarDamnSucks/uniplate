/**
 * @file 邮箱格式校验
 *
 * 与后端 class-validator 的 `@IsEmail`（validator.js）对齐，避免前端放行、
 * 后端 400：域名必须有合法 TLD（至少两个字母），不允许连续点或首尾点，
 * 本地部分按点分段且每段非空。比后端更严格（不接受 UTF-8 本地部分）是可接受的。
 */

/** 本地部分：允许的 ASCII 字符，点只能作为段分隔符 */
const LOCAL_PART =
  /^[a-zA-Z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-zA-Z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;

/** 单个域名标签：字母数字开头结尾，中间允许连字符 */
const DOMAIN_LABEL = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;

/** 顶层域名：至少两个字母 */
const TOP_LEVEL_DOMAIN = /^[a-zA-Z]{2,}$/;

/**
 * 判断邮箱是否合法
 *
 * @param value - 用户输入的邮箱（首尾空白会被忽略）
 * @returns 是否通过校验
 */
export function isValidEmail(value: string): boolean {
  const email = value.trim();
  if (!email || email.length > 254) return false;

  const at = email.lastIndexOf("@");
  if (at <= 0 || at === email.length - 1) return false;

  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (local.length > 64 || !LOCAL_PART.test(local)) return false;

  const labels = domain.split(".");
  if (labels.length < 2) return false;
  if (!TOP_LEVEL_DOMAIN.test(labels[labels.length - 1] ?? "")) return false;

  return labels.every((label) => DOMAIN_LABEL.test(label));
}
