/**
 * @file k6 登录辅助
 *
 * 登录响应体为 `{ code, message, data: { accessToken, ... } }`；refresh token
 * 走 httpOnly Cookie，由 k6 每个 VU 自己的 Cookie Jar 保存。
 */

import http from "k6/http";
import { check } from "k6";
import { ADMIN_PASSWORD, ADMIN_USERNAME, BASE_URL } from "./config.js";
import { observeRateLimit } from "./client.js";

/**
 * 使用压测账号登录
 *
 * @param {Record<string, string>} [tags] - k6 标签，默认标记为登录请求
 * @returns {{ response: import("k6/http").Response, token: string | null }} 响应与 accessToken
 */
export function login(tags = { name: "auth_login", kind: "login" }) {
  const response = http.post(
    `${BASE_URL}/auth/login`,
    JSON.stringify({
      username: ADMIN_USERNAME,
      password: ADMIN_PASSWORD,
    }),
    {
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      tags,
      timeout: "30s",
    },
  );
  // 登录不走 client.request，必须单独记入 429 限流比例
  observeRateLimit(response, tags);

  let token = null;
  try {
    const body = response.json();
    token = body && body.data ? body.data.accessToken : null;
  } catch {
    // 非 JSON 响应（网关错误页等）由下面的 check 统一报告
  }

  check(response, {
    "登录成功并返回 accessToken": () =>
      response.status === 200 && typeof token === "string" && token.length > 0,
  });

  return { response, token };
}
