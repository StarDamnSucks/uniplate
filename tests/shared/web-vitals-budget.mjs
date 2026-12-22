/**
 * @file Web Vitals 性能预算计算与判定
 *
 * 纯函数、无依赖：Playwright 性能套件与 scripts/__tests__ 共用同一份
 * 判定逻辑，确保「门禁会失败」本身也有单测覆盖。
 */

/**
 * 计算中位数
 *
 * @param {number[]} values - 数值列表
 * @returns {number} 中位数；空数组返回 NaN
 */
export function median(values) {
  if (!Array.isArray(values) || values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

/**
 * 对多次采样逐指标取中位数
 *
 * 单次 CI 运行容易受调度抖动影响，用中位数代表页面基线，避免偶发
 * 尖峰直接判红，同时仍能拦住持续回归。
 *
 * @param {{ lcpMs: number, inpMs: number, cls: number }[]} samples - 采样列表
 * @returns {{ lcpMs: number, inpMs: number, cls: number }} 汇总结果
 */
export function summarizeSamples(samples) {
  if (!Array.isArray(samples) || samples.length === 0) {
    throw new Error("Web Vitals 至少需要 1 个采样");
  }
  return {
    lcpMs: median(samples.map((sample) => sample.lcpMs)),
    inpMs: median(samples.map((sample) => sample.inpMs)),
    cls: median(samples.map((sample) => sample.cls)),
  };
}

/** 参与预算判定的指标键 */
const METRIC_KEYS = ["lcpMs", "inpMs", "cls"];

/**
 * 对比实测中位数与页面预算
 *
 * @param {{ lcpMs: number, inpMs: number, cls: number }} metrics - 实测中位数
 * @param {{ lcpMs: number, inpMs: number, cls: number }} budget - 页面预算
 * @returns {{ metric: string, actual: number, limit: number, ok: boolean }[]} 逐指标结果
 */
export function evaluateWebVitals(metrics, budget) {
  return METRIC_KEYS.map((metric) => {
    const actual = metrics[metric];
    const limit = budget[metric];
    return {
      metric,
      actual,
      limit,
      ok:
        Number.isFinite(actual) &&
        actual >= 0 &&
        Number.isFinite(limit) &&
        actual <= limit,
    };
  });
}

/**
 * 把判定结果格式化为可读的多行报告
 *
 * @param {string} page - 页面路由
 * @param {{ metric: string, actual: number, limit: number, ok: boolean }[]} checks - 判定结果
 * @returns {string}
 */
export function formatWebVitalsChecks(page, checks) {
  return checks
    .map((check) => {
      const unit = check.metric === "cls" ? "" : "ms";
      const digits = check.metric === "cls" ? 3 : 0;
      return `${check.ok ? "✔" : "✖"} ${page} ${check.metric}: ${check.actual.toFixed(digits)}${unit} / ${check.limit}${unit}`;
    })
    .join("\n");
}
