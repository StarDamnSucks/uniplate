/**
 * @file 菜单 metaInfo 解析
 *
 * 菜单的 metaInfo 是后端存储的 JSON 字符串，可能为空、非法或非对象。
 * 统一在此做容错解析，避免各调用方行为不一致。
 */

/** 安全解析菜单 metaInfo，非对象时回退为空对象 */
export function parseMenuMeta(
  metaInfo?: string | null,
): Record<string, unknown> {
  if (!metaInfo) return {};
  try {
    const parsed = JSON.parse(metaInfo) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}
