/**
 * @file k6 HTTP 客户端封装
 *
 * 统一拼接 BASE_URL、注入 Bearer Token、记录带标签的检查，避免每个脚本
 * 重复处理 header 与响应解析。标签约定：
 * - `name`：接口名（k6 会按它聚合请求指标）
 * - `kind`：list / read / write / login，阈值按它分组
 */

import http from "k6/http";
import { check } from "k6";
import { Counter, Rate } from "k6/metrics";
import { BASE_URL } from "./config.js";

/**
 * 非预期状态码计数
 *
 * 按 status 标签聚合后 summary 会显示 `unexpected_status{status:500}: N`，
 * 比只看 http_req_failed 的百分比更容易定位问题。
 */
const unexpectedStatus = new Counter("unexpected_status");

/**
 * 429 限流比例（issue #413）
 *
 * 与失败率、延迟分开统计并单列阈值：被限流的响应虽然快，但代表请求没有
 * 被真正处理，不能算作「性能达标」。压测环境关闭限流时该值应为 0。
 */
const rateLimited = new Rate("http_rate_limited");

/**
 * 记录一次响应是否被限流
 *
 * 不经过 {@link request} 的请求（如登录的原始 http.post）也要调用，
 * 否则 429 会从限流比例里漏掉。
 *
 * @param {import("k6/http").Response} response - k6 响应
 * @param {Record<string, string>} [tags] - 含 name / kind 的 k6 标签
 */
export function observeRateLimit(response, tags = {}) {
  rateLimited.add(response.status === 429, {
    name: tags.name || "unknown",
    kind: tags.kind || "other",
  });
}

/**
 * 发送一次 JSON 请求并记录状态码检查
 *
 * @param {string} method - HTTP 方法
 * @param {string} path - 以 `/` 开头的路径（可带查询串）
 * @param {object} [options]
 * @param {string} [options.token] - Access Token
 * @param {unknown} [options.body] - 会被 JSON 序列化的请求体
 * @param {Record<string, string>} [options.tags] - k6 标签
 * @param {number[]} [options.expected] - 期望的状态码，默认 [200]
 * @returns {import("k6/http").Response} k6 响应
 */
export function request(method, path, options = {}) {
  const {
    token,
    body,
    tags = {},
    expected = [200],
  } = options;

  const headers = { Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;

  let payload = null;
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }

  const response = http.request(method, `${BASE_URL}${path}`, payload, {
    headers,
    tags,
    timeout: "30s",
    // 并发写同一实体时 Prisma 会返回 P2034/P2028，API 映射为 409；
    // 对声明了 409 的请求，把它标记为预期结果，不污染 http_req_failed。
    responseCallback: http.expectedStatuses(...expected),
  });

  const label = tags.name || `${method} ${path}`;
  observeRateLimit(response, { name: label, kind: tags.kind });
  const passed = expected.indexOf(response.status) !== -1;
  if (!passed) {
    unexpectedStatus.add(1, { status: String(response.status) });
  }
  check(response, {
    [`${label} 返回 ${expected.join("/")}`]: () => passed,
  });

  return response;
}

/** GET 简写 */
export function get(path, options) {
  return request("GET", path, options);
}

/** POST 简写（默认接受 200/201） */
export function post(path, options = {}) {
  return request("POST", path, {
    expected: [200, 201],
    ...options,
  });
}

/** PUT 简写 */
export function put(path, options) {
  return request("PUT", path, options);
}

/** PATCH 简写 */
export function patch(path, options) {
  return request("PATCH", path, options);
}

/** DELETE 简写 */
export function del(path, options) {
  return request("DELETE", path, options);
}

/**
 * 安全解析 JSON 响应
 *
 * 错误页可能是 HTML 或空响应，直接调用 `response.json()` 会抛异常并中断迭代。
 *
 * @param {import("k6/http").Response} response - k6 响应
 * @returns {any | null} 解析结果，失败时为 null
 */
export function parseJson(response) {
  try {
    return response.json();
  } catch {
    return null;
  }
}
