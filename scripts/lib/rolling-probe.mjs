#!/usr/bin/env node
/**
 * @file 滚动重启验证用 HTTP 探针
 *
 * 以固定间隔向目标 URL 发请求，统计状态码与网络错误，供
 * `scripts/rolling-restart-check.sh` 在滚动重启窗口内持续采样：
 * - 2xx → ok
 * - 429 → throttled（API 限流，不是故障）
 * - 其它 4xx → clientErrors
 * - 5xx → serverErrors（验收要求必须为 0）
 * - 连接失败/超时 → networkErrors（验收要求必须为 0）
 *
 * 通过 `--stop-file` 指定的文件出现即停止（兼容任意平台的 shell 触发）；
 * 也支持 `--max-duration-ms` 作为兜底上限。结束时把 JSON 摘要写入
 * `--output` 文件并打印到 stdout。摘要只负责统计，退出码由调用方判断。
 *
 * 用法：
 *   node scripts/lib/rolling-probe.mjs --url http://127.0.0.1:18092/api/health/live \
 *     --interval-ms 40 --stop-file /tmp/probe.stop --output /tmp/probe.json
 */

import { existsSync, writeFileSync } from "node:fs";
import { setTimeout as sleepTimer } from "node:timers/promises";

import { isMainModule } from "./repo.mjs";

/**
 * 解析 CLI 参数（`--key value` 或 `--key=value`）
 *
 * @param {string[]} argv - `process.argv.slice(2)`
 * @returns {Record<string, string>} 参数表
 */
export function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg?.startsWith("--")) continue;
    const [rawKey, inlineValue] = arg.slice(2).split("=", 2);
    if (!rawKey) continue;
    if (inlineValue !== undefined) {
      args[rawKey] = inlineValue;
      continue;
    }
    const next = argv[index + 1];
    if (next !== undefined && !next.startsWith("--")) {
      args[rawKey] = next;
      index += 1;
    } else {
      args[rawKey] = "true";
    }
  }
  return args;
}

/**
 * 运行探针直到 stopFile 出现或达到最长运行时间
 *
 * @param {{
 *   url: string,
 *   intervalMs?: number,
 *   requestTimeoutMs?: number,
 *   stopFile?: string,
 *   maxDurationMs?: number,
 *   fetchImpl?: typeof fetch,
 * }} options - 目标 URL 与统计参数
 * @returns {Promise<{
 *   total: number, ok: number, throttled: number, clientErrors: number,
 *   serverErrors: number, networkErrors: number, statuses: Record<string, number>,
 *   samples: Array<{ at: number, detail: string }>, durationMs: number,
 * }>} 统计摘要（`samples` 只保留前 20 条异常）
 */
export async function runProbe(options) {
  const intervalMs = Math.max(0, options.intervalMs ?? 40);
  const requestTimeoutMs = Math.max(1, options.requestTimeoutMs ?? 2000);
  const maxDurationMs = Math.max(1, options.maxDurationMs ?? 120_000);
  const fetchImpl = options.fetchImpl ?? fetch;

  const summary = {
    total: 0,
    ok: 0,
    throttled: 0,
    clientErrors: 0,
    serverErrors: 0,
    networkErrors: 0,
    statuses: {},
    samples: [],
    durationMs: 0,
  };
  const startedAt = Date.now();
  const shouldStop = () =>
    Date.now() - startedAt >= maxDurationMs ||
    (options.stopFile !== undefined && existsSync(options.stopFile));
  const recordSample = (detail) => {
    if (summary.samples.length < 20) {
      summary.samples.push({ at: Date.now() - startedAt, detail });
    }
  };

  while (!shouldStop()) {
    const requestStartedAt = Date.now();
    summary.total += 1;
    try {
      const response = await fetchImpl(options.url, {
        signal: AbortSignal.timeout(requestTimeoutMs),
        redirect: "manual",
      });
      const key = String(response.status);
      summary.statuses[key] = (summary.statuses[key] ?? 0) + 1;
      if (response.status >= 200 && response.status < 300) {
        summary.ok += 1;
      } else if (response.status === 429) {
        summary.throttled += 1;
      } else if (response.status >= 500) {
        summary.serverErrors += 1;
        recordSample(`HTTP ${response.status}`);
      } else if (response.status >= 400) {
        summary.clientErrors += 1;
      }
      // 消费响应体，避免 keep-alive 连接被挂起的 body 占用
      await response.arrayBuffer().catch(() => undefined);
    } catch (error) {
      summary.networkErrors += 1;
      recordSample(error instanceof Error ? error.message : String(error));
    }

    const elapsed = Date.now() - requestStartedAt;
    let remaining = intervalMs - elapsed;
    while (remaining > 0 && !shouldStop()) {
      const step = Math.min(remaining, 25);
      await sleepTimer(step);
      remaining -= step;
    }
  }

  summary.durationMs = Date.now() - startedAt;
  return summary;
}

/** @returns {Promise<number>} 退出码 */
function main() {
  const args = parseArgs(process.argv.slice(2));
  const url = args["url"];
  if (!url) {
    console.error(
      "用法: node scripts/lib/rolling-probe.mjs --url <url> [--interval-ms 40] [--stop-file <path>] [--output <path>]",
    );
    return Promise.resolve(2);
  }
  const intervalMs = Number(args["interval-ms"] ?? 40);
  const maxDurationMs = Number(args["max-duration-ms"] ?? 120_000);
  if (!Number.isFinite(intervalMs) || !Number.isFinite(maxDurationMs)) {
    console.error("--interval-ms 与 --max-duration-ms 必须为数字");
    return Promise.resolve(2);
  }

  return runProbe({
    url,
    intervalMs,
    maxDurationMs,
    stopFile: args["stop-file"],
  }).then((summary) => {
    const json = `${JSON.stringify(summary, null, 2)}\n`;
    if (args["output"]) writeFileSync(args["output"], json, "utf8");
    process.stdout.write(json);
    return 0;
  });
}

if (isMainModule(import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    (error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    },
  );
}
