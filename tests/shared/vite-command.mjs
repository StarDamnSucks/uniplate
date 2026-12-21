/**
 * @file Vite dev server 启动命令
 *
 * 并行 E2E 的每个 shard 都会为同一个 admin-web 项目启动 Vite，而 Vite 8 的
 * command lock 只允许同一项目存在一个 dev 进程；分片模式必须显式跳过该锁。
 */

/** Vite CLI 入口（相对 apps/admin-web） */
const VITE_BIN = "node node_modules/vite/bin/vite.js";

/**
 * 构造 Vite dev server 启动命令
 *
 * @param {Record<string, string | undefined>} [env] - 环境变量
 * @returns {string}
 */
export function buildViteCommand(env = process.env) {
  return env.E2E_VITE_BYPASS_LOCK === "1"
    ? `${VITE_BIN} --bypass-lock`
    : VITE_BIN;
}
