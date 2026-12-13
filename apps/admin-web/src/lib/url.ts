/**
 * 判断是否为可安全用于站内导航的路径。
 *
 * 只接受以单个 `/` 开头的站内绝对路径，拒绝协议、协议相对路径和反斜杠，
 * 避免后端/外部数据把 `javascript:`、`//evil.com` 等注入 `<Link to>`。
 */
export function isSafeInternalPath(
  path: string | null | undefined,
): path is string {
  if (!path) return false;
  if (!path.startsWith("/") || path.startsWith("//")) return false;
  if (path.includes("\\")) return false;
  for (const char of path) {
    const code = char.charCodeAt(0);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  return true;
}

/** 将路径转换为安全的站内路径，非法时回退 */
export function toSafeInternalPath(
  path: string | null | undefined,
  fallback = "#",
): string {
  return isSafeInternalPath(path) ? path : fallback;
}
