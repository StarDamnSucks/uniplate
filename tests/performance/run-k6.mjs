#!/usr/bin/env node
/**
 * @file k6 压测入口
 *
 * 统一本地与 CI 的调用方式：
 * - 优先使用 PATH 上的 k6（CI 通过 setup-k6-action 安装固定版本）；
 * - 本机没有 k6 时回退到固定 digest 的 grafana/k6 容器；
 * - 自动转发 `PERF_*` 环境变量，并把 summary JSON 写到
 *   `tests/performance/k6/results/`（已 gitignore）。
 *
 * 用法：
 *   node tests/performance/run-k6.mjs smoke
 *   node tests/performance/run-k6.mjs load --env PERF_BASE_URL=http://127.0.0.1:8080
 *   pnpm test:perf:smoke
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const K6_DIR = path.join(HERE, "k6");
const RESULTS_DIR = path.join(K6_DIR, "results");

/** 固定版本的 k6 镜像；与 CI 中 setup-k6-action 安装的版本保持一致 */
const K6_IMAGE =
  "grafana/k6:2.4.0@sha256:d41bb79cd8de5a7ad619b53570e3712633e8bff0937010a5c6c57a4747e7a276";

/** 允许的场景名 */
const SCENARIOS = new Set(["smoke", "load", "stress", "soak", "spike"]);

/**
 * 判断可执行文件是否在 PATH 上
 *
 * @param {string} name - 命令名
 * @returns {boolean} 是否存在
 */
function hasBinary(name) {
  return spawnSync("sh", ["-c", `command -v ${name}`], {
    stdio: "ignore",
  }).status === 0;
}

/**
 * 把本机回环地址换成 Docker Desktop 的可访问地址
 *
 * Linux 使用 `--network host` 不需要改写；macOS 的容器访问宿主机必须走
 * `host.docker.internal`。
 *
 * @param {string} url - 原始 API 地址
 * @returns {string} 容器内可访问的地址
 */
function rewriteForDocker(url) {
  if (process.platform !== "darwin") return url;
  return url.replace(
    /^(https?:\/\/)(localhost|127\.0\.0\.1)(?=[:/]|$)/,
    "$1host.docker.internal",
  );
}

const argv = process.argv.slice(2);
const scenario = argv.length > 0 && !argv[0].startsWith("-") ? argv[0] : "smoke";
const extraArgs =
  argv.length > 0 && !argv[0].startsWith("-") ? argv.slice(1) : argv;

if (!SCENARIOS.has(scenario)) {
  console.error(
    `未知场景：${scenario}。可选：${[...SCENARIOS].join(", ")}`,
  );
  process.exit(2);
}

fs.mkdirSync(RESULTS_DIR, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const summaryName = `${scenario}-${stamp}.json`;
const summaryPath = path.join(RESULTS_DIR, summaryName);

const baseUrl =
  process.env.PERF_BASE_URL || process.env.BASE_URL || "http://127.0.0.1:8080";

const k6Binary = process.env.K6_BIN || (hasBinary("k6") ? "k6" : null);
const useDocker = !k6Binary;
if (useDocker && !hasBinary("docker")) {
  console.error(
    "未找到 k6 或 docker。请安装 k6（https://k6.io）或启动 Docker 后重试。",
  );
  process.exit(2);
}

const dockerBaseUrl = useDocker ? rewriteForDocker(baseUrl) : baseUrl;

// 转发 PERF_* 配置；METRICS_TOKEN 只在未显式提供 PERF_METRICS_TOKEN 时兜底
const forwardedEnv = {};
for (const [key, value] of Object.entries(process.env)) {
  if (key.startsWith("PERF_") && value) forwardedEnv[key] = value;
}
if (process.env.METRICS_TOKEN && !forwardedEnv.PERF_METRICS_TOKEN) {
  forwardedEnv.PERF_METRICS_TOKEN = process.env.METRICS_TOKEN;
}
forwardedEnv.PERF_BASE_URL = dockerBaseUrl;

const envArgs = Object.entries(forwardedEnv).flatMap(([key, value]) => [
  "-e",
  `${key}=${value}`,
]);

const scriptPath = useDocker
  ? `/scripts/${scenario}.js`
  : path.join(K6_DIR, `${scenario}.js`);
const summaryTarget = useDocker ? `/results/${summaryName}` : summaryPath;

const k6Args = [
  "run",
  "--summary-trend-stats=avg,min,med,max,p(90),p(95),p(99)",
  `--summary-export=${summaryTarget}`,
  ...envArgs,
  ...extraArgs,
  scriptPath,
];

let command;
let args;
if (useDocker) {
  const dockerArgs = [
    "run",
    "--rm",
    "-i",
    "-v",
    `${K6_DIR}:/scripts:ro`,
    "-v",
    `${RESULTS_DIR}:/results`,
  ];
  // 让容器写出的 summary 属于当前用户，而不是 root
  if (typeof process.getuid === "function") {
    dockerArgs.push("--user", `${process.getuid()}:${process.getgid()}`);
  }
  if (process.platform === "linux") {
    dockerArgs.push("--network", "host");
  }
  command = "docker";
  args = [...dockerArgs, K6_IMAGE, ...k6Args];
} else {
  command = k6Binary;
  args = k6Args;
}

console.log(`▶ k6 ${scenario}（${useDocker ? "docker" : "binary"}）`);
const result = spawnSync(command, args, { stdio: "inherit", cwd: K6_DIR });

if (fs.existsSync(summaryPath)) {
  console.log(`📄 summary: ${path.relative(process.cwd(), summaryPath)}`);
}

process.exit(result.status === null ? 1 : result.status);
