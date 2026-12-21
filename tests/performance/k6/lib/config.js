/**
 * @file k6 压测通用配置
 *
 * 所有可调参数都走 `PERF_*` 环境变量，脚本本身不写死目标地址、账号或时长，
 * 便于本地、独立 perf 环境与 CI 复用同一套脚本。
 */

/** 被测 API 地址（去掉末尾斜杠，避免拼出 `//sys-users`） */
export const BASE_URL = (
  __ENV.PERF_BASE_URL ||
  __ENV.BASE_URL ||
  "http://127.0.0.1:8080"
).replace(/\/+$/, "");

/** 压测登录账号（perf 环境默认沿用开发种子账号） */
export const ADMIN_USERNAME = __ENV.PERF_USERNAME || "admin";

/** 压测登录密码 */
export const ADMIN_PASSWORD = __ENV.PERF_PASSWORD || "admin123";

/**
 * /metrics 读取令牌
 *
 * 可选：配置后 setup/teardown 会读取操作日志指标，并在丢失量增加时让整轮压测失败。
 * 未配置时跳过这些断言，只保留 k6 自身的 HTTP 指标。
 */
export const METRICS_TOKEN =
  __ENV.PERF_METRICS_TOKEN || __ENV.METRICS_TOKEN || "";

/** 混合场景权重（百分比，三者之和应约为 100） */
export const READ_WEIGHT = numberFromEnv("PERF_READ_WEIGHT", 70);
export const WRITE_WEIGHT = numberFromEnv("PERF_WRITE_WEIGHT", 20);
export const LOGIN_WEIGHT = numberFromEnv("PERF_LOGIN_WEIGHT", 10);

/** 每次迭代后的思考时间（毫秒），模拟真实用户节奏 */
export const THINK_TIME_MS = numberFromEnv("PERF_THINK_TIME_MS", 200);

/** 列表请求的默认页大小 */
export const LIST_PAGE_SIZE = numberFromEnv("PERF_LIST_PAGE_SIZE", 10);

/** 深度分页概率（0–1）：偶尔翻到很深的页，观察 OFFSET + count 成本 */
export const DEEP_PAGE_RATIO = numberFromEnv("PERF_DEEP_PAGE_RATIO", 0.01);

/** 是否在压测中执行写操作（只应对 perf 库开启） */
export const WRITE_ENABLED = (__ENV.PERF_WRITE_ENABLED || "1") !== "0";

/** 是否创建并删除用户（写场景中最重的一类） */
export const CREATE_USER_ENABLED =
  (__ENV.PERF_CREATE_USER_ENABLED || "1") !== "0";

/** Access Token 复用时长（毫秒）：超过后重新登录，避免 2h soak 中途过期 */
export const TOKEN_TTL_MS = numberFromEnv(
  "PERF_TOKEN_TTL_MS",
  10 * 60 * 1000,
);

/** summary 中 Trend 指标的分位值：默认没有 p99，必须显式声明 */
export const SUMMARY_TREND_STATS = [
  "avg",
  "min",
  "med",
  "max",
  "p(90)",
  "p(95)",
  "p(99)",
];

/**
 * 读取数值型环境变量
 *
 * @param {string} name - 环境变量名
 * @param {number} fallback - 未设置或非法时的默认值
 * @returns {number} 解析后的数值
 */
export function numberFromEnv(name, fallback) {
  const raw = __ENV[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

/**
 * 读取时长型环境变量（k6 接受 `30s` / `5m` / `2h` 写法）
 *
 * @param {string} name - 环境变量名
 * @param {string} fallback - 未设置时的默认时长
 * @returns {string} k6 时长字符串
 */
export function durationFromEnv(name, fallback) {
  return __ENV[name] || fallback;
}

/**
 * 生成基础阈值
 *
 * 默认值来自性能审查建议：通用 p95 < 500ms、p99 < 1s、错误率 < 1%；
 * 列表与登录按各自的交互特征更严或更宽。压测环境未调优时先看数字，
 * 不要为了变绿直接放宽阈值。
 *
 * @param {Record<string, string[]>} overrides - 覆盖或追加的阈值
 * @returns {Record<string, string[]>} k6 thresholds
 */
export function baseThresholds(overrides = {}) {
  return {
    checks: ["rate>0.99"],
    http_req_failed: ["rate<0.01"],
    // 429 率单列：压测关闭限流时应为 0；被限流的请求很快返回，但不算达标
    http_rate_limited: ["rate<0.001"],
    // 延迟只看预期内（2xx/声明的 409）响应：429/5xx 不计入，避免快速拒绝稀释 p95/p99
    "http_req_duration{expected_response:true}": ["p(95)<500", "p(99)<1000"],
    "http_req_duration{kind:list,expected_response:true}": [
      "p(95)<300",
      "p(99)<800",
    ],
    "http_req_duration{kind:login,expected_response:true}": [
      "p(95)<800",
      "p(99)<1500",
    ],
    "http_req_duration{kind:write,expected_response:true}": [
      "p(95)<500",
      "p(99)<1000",
    ],
    ...overrides,
  };
}

/**
 * 生成基础 options
 *
 * @param {Record<string, unknown>} overrides - 覆盖项（scenarios/thresholds 等）
 * @returns {Record<string, unknown>} k6 options
 */
export function baseOptions(overrides = {}) {
  return {
    summaryTrendStats: SUMMARY_TREND_STATS,
    tags: { suite: "k6" },
    thresholds: baseThresholds(),
    ...overrides,
  };
}
