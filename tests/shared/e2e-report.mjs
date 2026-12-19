/**
 * @file E2E 报告目录命名
 *
 * 单跑、并行分片与 CI 的冒烟 / 关键路径必须使用独立报告目录；
 * 当 E2E_REPORT_DIR 作为基础目录与 shard 索引同时存在时追加 shard 后缀。
 */

/**
 * 解析当前 E2E 进程应使用的报告目录名
 *
 * @param {Record<string, string | undefined>} [env] - 环境变量
 * @returns {string}
 */
export function resolveE2eReportDir(env = process.env) {
  const configured = env["E2E_REPORT_DIR"]?.trim();
  const shardIndex = env["E2E_SHARD_INDEX"]?.trim();
  if (configured) {
    return shardIndex ? `${configured}-shard-${shardIndex}` : configured;
  }
  return shardIndex ? `e2e-shard-${shardIndex}` : "e2e";
}
