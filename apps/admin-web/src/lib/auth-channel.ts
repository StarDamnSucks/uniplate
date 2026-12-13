/**
 * @file 跨标签页认证广播
 *
 * 登出时通知同一浏览器的其他标签页立即清除认证状态，
 * 避免旧标签页继续使用内存中的 Access Token。
 */

const AUTH_CHANNEL = "uniplate-auth";

type AuthMessage = { type: "logout" };

/** 广播登出事件；不支持 BroadcastChannel 的环境直接跳过 */
export function broadcastLogout(): void {
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(AUTH_CHANNEL);
  channel.postMessage({ type: "logout" } satisfies AuthMessage);
  channel.close();
}

/** 订阅登出事件，返回取消订阅函数 */
export function subscribeLogout(onLogout: () => void): () => void {
  if (typeof BroadcastChannel === "undefined") return () => {};
  const channel = new BroadcastChannel(AUTH_CHANNEL);
  const handler = (event: MessageEvent<AuthMessage>) => {
    if (event.data?.type === "logout") onLogout();
  };
  channel.addEventListener("message", handler);
  return () => {
    channel.removeEventListener("message", handler);
    channel.close();
  };
}
