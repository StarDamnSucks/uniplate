/** 从 unknown 值中安全提取字符串（必填字段） */
export function reqString(value: unknown, fallback = ""): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean")
    return String(value);
  return fallback;
}

/** 从 unknown 值中安全提取可选字符串 */
export function optString(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  return undefined;
}
