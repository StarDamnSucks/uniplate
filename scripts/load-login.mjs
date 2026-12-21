#!/usr/bin/env node
/**
 * @file 登录接口并发压测
 *
 * 并发请求 `POST /auth/login`，统计 p50/p95/p99 延迟，并在压测期间采样
 * `/metrics` 的 Node 事件循环延迟，用于验证密码哈希已移出主线程。
 *
 * 前置：
 * - API 已启动，且 `METRICS_ENABLED=true`、`METRICS_TOKEN=<token>`；
 * - 压测期间关闭限流（非生产环境 `THROTTLE_ENABLED=false`），否则会大量 429。
 *
 * 用法：
 *   node scripts/load-login.mjs --metrics-token loadtest \
 *     --concurrency 8 --requests 200
 *
 * 退出码：阈值全部达标为 0，否则为 1。
 */
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    url: { type: "string", default: "http://127.0.0.1:8080" },
    username: { type: "string", default: "admin" },
    password: { type: "string", default: "admin123" },
    concurrency: { type: "string", default: "8" },
    requests: { type: "string", default: "200" },
    warmup: { type: "string", default: "2" },
    "metrics-token": { type: "string" },
    "sample-interval-ms": { type: "string", default: "200" },
    "max-p95-ms": { type: "string", default: "800" },
    "max-p99-ms": { type: "string", default: "1500" },
    "max-eventloop-p99-ms": { type: "string", default: "100" },
  },
});

const baseUrl = values.url.replace(/\/+$/, "");
const concurrency = Number(values.concurrency);
const totalRequests = Number(values.requests);
const warmupRequests = Number(values.warmup);
const sampleIntervalMs = Number(values["sample-interval-ms"]);
const maxP95Ms = Number(values["max-p95-ms"]);
const maxP99Ms = Number(values["max-p99-ms"]);
const maxEventLoopP99Ms = Number(values["max-eventloop-p99-ms"]);

const loginBody = JSON.stringify({
  username: values.username,
  password: values.password,
});

/** 休眠指定毫秒 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 最近秩法计算分位值
 *
 * @param {number[]} samples - 样本
 * @param {number} ratio - 分位比例（0–1）
 * @returns {number} 分位值；无样本时为 Infinity
 */
function percentile(samples, ratio) {
  if (samples.length === 0) return Number.POSITIVE_INFINITY;
  const sorted = [...samples].sort((a, b) => a - b);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(sorted.length * ratio) - 1),
  );
  return sorted[index];
}

/**
 * 发起一次登录请求
 *
 * @returns {Promise<{ status: number, ms: number }>} 状态码与耗时
 */
async function loginOnce() {
  const startedAt = performance.now();
  try {
    const response = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: loginBody,
    });
    // 读完响应体，确保连接被释放
    await response.text();
    return { status: response.status, ms: performance.now() - startedAt };
  } catch {
    return { status: 0, ms: performance.now() - startedAt };
  }
}

/**
 * 读取 /metrics 中的事件循环延迟指标
 *
 * @returns {Promise<{ p99: number, max: number } | null>} 毫秒；指标不可用时为 null
 */
async function readEventLoopLag() {
  const headers = values["metrics-token"]
    ? { authorization: `Bearer ${values["metrics-token"]}` }
    : {};
  try {
    const response = await fetch(`${baseUrl}/metrics`, { headers });
    if (!response.ok) return null;
    const text = await response.text();
    const read = (name) => {
      const match = new RegExp(`^${name}\\s+([\\d.e+-]+)$`, "m").exec(text);
      return match ? Number(match[1]) * 1000 : undefined;
    };
    const p99 = read("nodejs_eventloop_lag_p99_seconds");
    const max = read("nodejs_eventloop_lag_max_seconds");
    if (p99 === undefined) return null;
    return { p99, max: max ?? p99 };
  } catch {
    return null;
  }
}

/** 顺序预热：让首个登录完成旧哈希升级、模块加载与连接建立 */
for (let index = 0; index < warmupRequests; index += 1) {
  const result = await loginOnce();
  if (result.status !== 200) {
    console.error(`[load] 预热失败：HTTP ${result.status}`);
    process.exit(1);
  }
}

const latencies = [];
const statusCounts = new Map();
let issued = 0;

const sampling = { running: true };
const lagP99Samples = [];

/** 压测期间持续采样事件循环 p99 */
async function sampleEventLoop() {
  while (sampling.running) {
    const lag = await readEventLoopLag();
    if (lag) lagP99Samples.push(lag.p99);
    await sleep(sampleIntervalMs);
  }
}

/** 单个并发工作协程：领取序号直到请求配额用完 */
async function worker() {
  for (;;) {
    const index = issued;
    issued += 1;
    if (index >= totalRequests) return;
    const result = await loginOnce();
    latencies.push(result.ms);
    statusCounts.set(
      result.status,
      (statusCounts.get(result.status) ?? 0) + 1,
    );
  }
}

const samplingTask = sampleEventLoop();
const startedAt = performance.now();
await Promise.all(Array.from({ length: concurrency }, () => worker()));
const elapsedMs = performance.now() - startedAt;
sampling.running = false;
await samplingTask;

const successes = statusCounts.get(200) ?? 0;
const failures = totalRequests - successes;
const statusText = [...statusCounts.entries()]
  .sort(([a], [b]) => a - b)
  .map(([status, count]) => `${status || "网络错误"}:${count}`)
  .join(" ");
const observedLagP99 = lagP99Samples.length
  ? Math.max(...lagP99Samples)
  : Number.NaN;

console.log(
  `[load] 并发=${concurrency} 请求=${totalRequests} 成功=${successes} 失败=${failures}（${statusText}）`,
);
console.log(
  `[load] 吞吐=${(totalRequests / (elapsedMs / 1000)).toFixed(1)} req/s`,
);
console.log(
  `[load] 登录延迟 p50=${percentile(latencies, 0.5).toFixed(0)}ms ` +
    `p95=${percentile(latencies, 0.95).toFixed(0)}ms ` +
    `p99=${percentile(latencies, 0.99).toFixed(0)}ms ` +
    `max=${Math.max(...latencies).toFixed(0)}ms`,
);
console.log(
  `[load] 事件循环 p99 采样峰值=${Number.isNaN(observedLagP99) ? "不可用（检查 METRICS_ENABLED/METRICS_TOKEN）" : `${observedLagP99.toFixed(1)}ms`}（${lagP99Samples.length} 次采样）`,
);

const checks = [
  ["全部登录成功", failures === 0],
  ["登录 p95", percentile(latencies, 0.95) <= maxP95Ms],
  ["登录 p99", percentile(latencies, 0.99) <= maxP99Ms],
  [
    "事件循环 p99",
    !Number.isNaN(observedLagP99) && observedLagP99 <= maxEventLoopP99Ms,
  ],
];
const failedChecks = checks.filter(([, passed]) => !passed);
for (const [name, passed] of checks) {
  console.log(`[load] ${passed ? "✔" : "✖"} ${name}`);
}
process.exit(failedChecks.length === 0 ? 0 : 1);
