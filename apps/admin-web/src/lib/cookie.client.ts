// Client-side cookie utilities.
// These functions manage cookies in the browser only.

function writeClientCookie(serializedCookie: string) {
  // httpOnly 之外的偏好设置使用 document.cookie 以兼容所有浏览器
  document.cookie = serializedCookie;
}

export function setClientCookie(key: string, value: string, days = 7) {
  const expires = new Date(Date.now() + days * 864e5).toUTCString();
  const secure = location.protocol === "https:" ? "; Secure" : "";
  // 对值进行编码，防止特殊字符破坏 cookie 格式
  writeClientCookie(
    `${key}=${encodeURIComponent(value)}; expires=${expires}; path=/; SameSite=Lax${secure}`,
  );
}

export function getClientCookie(key: string): string | null {
  try {
    const cookies = document.cookie.split("; ");
    for (const cookie of cookies) {
      const [cookieKey, ...rest] = cookie.split("=");
      if (cookieKey === key) {
        return decodeURIComponent(rest.join("="));
      }
    }
  } catch {
    // document.cookie 不可用时静默失败
  }
  return null;
}

export function deleteClientCookie(key: string) {
  // Secure Cookie 只能被同样带 Secure 的 Set-Cookie 覆盖（浏览器 "leave
  // secure cookies alone"），HTTPS 下必须补上 Secure 才删得掉。
  const secure = location.protocol === "https:" ? "; Secure" : "";
  writeClientCookie(`${key}=; max-age=0; path=/; SameSite=Lax${secure}`);
}

/** 认证 Cookie 在 Secure 环境（HTTPS）下带 __Host- 前缀 */
const HOST_COOKIE_PREFIX = "__Host-";

/**
 * 读取认证类 Cookie
 *
 * 生产 HTTPS 下服务端使用 `__Host-` 前缀，开发 HTTP 下无前缀；两种都读，
 * 优先带前缀的值。
 */
export function getAuthCookie(key: string): string | null {
  return getClientCookie(`${HOST_COOKIE_PREFIX}${key}`) ?? getClientCookie(key);
}

/**
 * 删除认证类 Cookie
 *
 * 两种名字都清：切换协议/前缀后旧 Cookie 仍可能残留。
 */
export function deleteAuthCookie(key: string) {
  deleteClientCookie(`${HOST_COOKIE_PREFIX}${key}`);
  deleteClientCookie(key);
}
