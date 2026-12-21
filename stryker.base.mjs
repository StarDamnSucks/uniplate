/**
 * Stryker 变异测试共用配置。
 *
 * 试点阶段只生成报告，不因分数低于阈值而让任务失败（break: null）；
 * 各包在 stryker.config.mjs 中只声明本包要变异的试点文件。
 */
export const baseMutationConfig = {
  testRunner: "vitest",
  plugins: ["@stryker-mutator/vitest-runner"],
  coverageAnalysis: "perTest",
  reporters: ["progress", "clear-text", "html", "json"],
  // 目标线：低 70 / 高 80；试点期不阻断流水线
  thresholds: { high: 80, low: 70, break: null },
  timeoutMS: 15_000,
};
