import {
  test,
  expect,
  type APIRequestContext,
} from "../shared/fixtures/api";

import {
  E2E_ADMIN_PASSWORD,
  E2E_ADMIN_USERNAME,
  E2E_API_URL,
} from "../shared/e2e-env";

/**
 * API 性能基准
 *
 * - 直连 API（不经过 Vite 代理）
 * - 先预热 NestJS/Prisma，再多次采样取 p95，避免单次抖动误判
 * - 阈值按本机/CI 的 dev server 环境放宽，只拦截明显回归
 */
const LOGIN_THRESHOLD = 800;
const LIST_THRESHOLD = 1_200;
// 10 个样本的「p95」按最近秩法等于最大值，单次 GC 抖动即可打红门禁；
// 20 个样本时 p95 为第 19 个值，仍能拦住明显回归但更稳定。
const SAMPLES = 20;

let api: APIRequestContext;
let accessToken: string;

const authHeaders = () => ({ Authorization: `Bearer ${accessToken}` });

/** 最近秩法计算分位值 */
function percentile(values: number[], ratio: number): number {
  if (values.length === 0) return Number.POSITIVE_INFINITY;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(sorted.length * ratio) - 1),
  );
  return sorted[index] ?? Number.POSITIVE_INFINITY;
}

/** 计算 p95 延迟 */
function p95(values: number[]): number {
  return percentile(values, 0.95);
}

/** 输出 p50/p95/max，便于区分门禁失败是抖动还是回归 */
function logLatency(label: string, values: number[]): void {
  const p50 = percentile(values, 0.5);
  const max = Math.max(...values);
  console.log(
    `[perf] ${label}: p50=${p50.toFixed(0)}ms p95=${p95(values).toFixed(0)}ms max=${max.toFixed(0)}ms`,
  );
}

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext({
    baseURL: E2E_API_URL,
  });

  const login = await api.post("/auth/login", {
    data: { username: E2E_ADMIN_USERNAME, password: E2E_ADMIN_PASSWORD },
  });
  expect(login.status()).toBe(200);
  accessToken = (await login.json()).data.accessToken;

  // 预热：排除首个请求的模块加载/连接建立成本
  for (let i = 0; i < 2; i += 1) {
    await api.get("/sys-users", {
      headers: authHeaders(),
      params: { pageNum: 1, pageSize: 10 },
    });
    await api.get("/sys-roles", {
      headers: authHeaders(),
      params: { pageNum: 1, pageSize: 10 },
    });
  }
});

test.afterAll(async () => {
  await api.dispose();
});

test("登录接口 p95 响应时间", async () => {
  const latencies: number[] = [];
  for (let i = 0; i < SAMPLES; i += 1) {
    const start = performance.now();
    const response = await api.post("/auth/login", {
      data: { username: E2E_ADMIN_USERNAME, password: E2E_ADMIN_PASSWORD },
    });
    latencies.push(performance.now() - start);
    expect(response.status()).toBe(200);
  }
  logLatency("登录接口", latencies);
  expect(p95(latencies)).toBeLessThan(LOGIN_THRESHOLD);
});

test("用户列表接口 p95 响应时间", async () => {
  const latencies: number[] = [];
  for (let i = 0; i < SAMPLES; i += 1) {
    const start = performance.now();
    const response = await api.get("/sys-users", {
      headers: authHeaders(),
      params: { pageNum: 1, pageSize: 10 },
    });
    latencies.push(performance.now() - start);
    expect(response.status()).toBe(200);
  }
  logLatency("用户列表接口", latencies);
  expect(p95(latencies)).toBeLessThan(LIST_THRESHOLD);
});

test("角色列表接口 p95 响应时间", async () => {
  const latencies: number[] = [];
  for (let i = 0; i < SAMPLES; i += 1) {
    const start = performance.now();
    const response = await api.get("/sys-roles", {
      headers: authHeaders(),
      params: { pageNum: 1, pageSize: 10 },
    });
    latencies.push(performance.now() - start);
    expect(response.status()).toBe(200);
  }
  logLatency("角色列表接口", latencies);
  expect(p95(latencies)).toBeLessThan(LIST_THRESHOLD);
});
