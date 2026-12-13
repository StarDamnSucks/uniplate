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
  writeClientCookie(`${key}=; max-age=0; path=/; SameSite=Lax`);
}
