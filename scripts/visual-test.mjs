#!/usr/bin/env node
/**
 * @file 在固定 Playwright 容器中运行视觉回归测试
 *
 * 视觉基线绑定固定 Linux/amd64 容器（Playwright 官方镜像 + Node 26 + pnpm 11），
 * 避免 macOS/Linux 字体与渲染差异导致截图基线随机器漂移。脚本只把仓库文件
 * 复制到固定位置的临时目录供容器只读挂载，容器内重新安装依赖与运行测试，
 * 不污染宿主机 node_modules。
 *
 * 更新基线时使用 `pnpm test:visual:update`：候选截图写入被忽略的
 * `test-results/visual/snapshots/`，不会直接覆盖已提交基线，需按
 * `tests/visual/README.md` 的审查流程人工确认后再复制。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { isMainModule, repoRoot } from "./lib/repo.mjs";

const ROOT = repoRoot();
const DOCKERFILE = "docker/Dockerfile.visual";
const CONTAINER_HOST = "host.docker.internal";
const VISUAL_CONFIG = "tests/visual/playwright.config.ts";
const OUTPUT_DIR = path.join(ROOT, "test-results", "visual");
const STAGE_DIR = path.join(ROOT, "test-results", ".visual-source");
/** 宿主机架构 → 容器平台；使用原生架构避免在 Apple Silicon 上模拟 amd64 运行 Node 26 */
const PLATFORM_BY_ARCH = {
  x64: "linux/amd64",
  arm64: "linux/arm64",
};

/**
 * 解析当前宿主机应使用的容器平台
 *
 * @param {string} [arch] - Node `process.arch`
 * @returns {string}
 */
export function resolveVisualPlatform(arch = process.arch) {
  const platform = PLATFORM_BY_ARCH[arch];
  if (!platform) throw new Error(`不支持的宿主机架构: ${arch}`);
  return platform;
}

const PLATFORM = resolveVisualPlatform();
const IMAGE_TAG = `uniplate-visual:playwright-1.61.1-node-26.15.0-${process.arch}`;

/** 容器内执行流程：只拷贝源码，依赖与测试均在容器内完成 */
const CONTAINER_SCRIPT = `
set -euo pipefail
mkdir -p /workspace
cp -a /src/. /workspace/
cd /workspace
cp apps/admin-api/.env.example apps/admin-api/.env
cp packages/database/.env.example packages/database/.env
pnpm install --frozen-lockfile
node scripts/e2e-reset.mjs
status=0
if [ "\${VISUAL_UPDATE:-0}" = "1" ]; then
  node scripts/playwright.mjs test --config=${VISUAL_CONFIG} --update-snapshots || status=$?
else
  node scripts/playwright.mjs test --config=${VISUAL_CONFIG} || status=$?
fi
mkdir -p /out/artifacts /out/snapshots
if [ -d /workspace/test-results/visual ]; then
  cp -a /workspace/test-results/visual/. /out/artifacts/ || true
fi
if [ "\${VISUAL_UPDATE:-0}" = "1" ] && [ "$status" -eq 0 ]; then
  for dir in /workspace/tests/visual/*-snapshots; do
    [ -d "$dir" ] || continue
    name="$(basename "$dir")"
    mkdir -p "/out/snapshots/$name"
    cp -a "$dir/." "/out/snapshots/$name/"
  done
fi
exit "$status"
`;

/**
 * 解析命令行参数
 *
 * @param {string[]} argv - 不含 node / 脚本路径的参数
 * @returns {{ updateSnapshots: boolean }}
 */
export function parseVisualArgs(argv) {
  let updateSnapshots = false;
  for (const arg of argv) {
    if (arg === "--update-snapshots") {
      updateSnapshots = true;
      continue;
    }
    throw new Error(`未知参数: ${arg}`);
  }
  return { updateSnapshots };
}

/**
 * 把指向本机回环地址的连接串改写为容器可访问的宿主机地址
 *
 * @param {string} rawUrl - 原始连接串
 * @param {string} [targetHost] - 容器内可达的宿主机名
 * @returns {string}
 */
export function rewriteLoopbackForContainer(
  rawUrl,
  targetHost = CONTAINER_HOST,
) {
  const url = new URL(rawUrl);
  if (
    url.hostname === "localhost" ||
    url.hostname === "127.0.0.1" ||
    url.hostname === "::1" ||
    url.hostname === "[::1]"
  ) {
    url.hostname = targetHost;
  }
  return url.toString();
}

/**
 * 解析传入容器的 E2E 连接配置与显式放行标记
 *
 * Docker 容器内的 `host.docker.internal` 实际仍是宿主机本机，但 E2E
 * 目标守卫按非回环主机处理；这里只在改写为本机容器网关时自动放行，
 * 其他远程地址仍需调用方显式设置 `E2E_ALLOW_REMOTE_*`。
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {Record<string, string>}
 */
export function resolveVisualEnv(env = process.env) {
  const rawDatabaseUrl =
    env.VISUAL_E2E_DATABASE_URL ??
    env.E2E_DATABASE_URL ??
    "postgresql://user:password@localhost:5432/uniplate_e2e?schema=public";
  const rawRedisUrl =
    env.VISUAL_E2E_REDIS_URL ?? env.E2E_REDIS_URL ?? "redis://localhost:6379/1";

  const databaseUrl = rewriteLoopbackForContainer(rawDatabaseUrl);
  const redisUrl = rewriteLoopbackForContainer(rawRedisUrl);
  const databaseHost = new URL(databaseUrl).hostname;
  const redisHost = new URL(redisUrl).hostname;

  /** @type {Record<string, string>} */
  const containerEnv = {
    E2E_DATABASE_URL: databaseUrl,
    E2E_REDIS_URL: redisUrl,
  };

  if (
    databaseHost === CONTAINER_HOST ||
    env.E2E_ALLOW_REMOTE_DB === "1"
  ) {
    containerEnv.E2E_ALLOW_REMOTE_DB = "1";
  }
  if (
    redisHost === CONTAINER_HOST ||
    env.E2E_ALLOW_REMOTE_REDIS === "1"
  ) {
    containerEnv.E2E_ALLOW_REMOTE_REDIS = "1";
  }
  if (env.CI) {
    containerEnv.CI = env.CI;
  }
  return containerEnv;
}

/**
 * 列出需要进入临时构建上下文的仓库文件
 *
 * 使用 git 的 tracked + untracked 非忽略文件集合：不会把 node_modules、
 * .env、构建缓存、worktree 目录或本地数据库备份带进容器。
 *
 * @param {string} [root] - 仓库根目录
 * @returns {string[]} 相对仓库根目录的 POSIX 路径
 */
export function listWorkspaceFiles(root = ROOT) {
  const result = spawnSync(
    "git",
    ["ls-files", "-co", "--exclude-standard", "-z"],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`列出仓库文件失败: ${result.stderr || result.status}`);
  }
  return result.stdout.split("\0").filter(Boolean);
}

/**
 * 把待测试文件复制到只读挂载的临时上下文目录
 *
 * @param {string} root - 仓库根目录
 * @param {string} dest - 临时上下文目录
 * @param {string[]} files - 相对仓库根目录的文件列表
 */
function stageWorkspace(root, dest, files) {
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  for (const relative of files) {
    const source = path.join(root, relative);
    const target = path.join(dest, relative);
    if (!target.startsWith(`${dest}${path.sep}`)) {
      throw new Error(`非法仓库路径: ${relative}`);
    }
    let stat;
    try {
      stat = fs.lstatSync(source);
    } catch {
      // 索引中已删除但尚未暂存的文件不在本次上下文中
      continue;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (stat.isSymbolicLink()) {
      fs.symlinkSync(fs.readlinkSync(source), target);
    } else if (stat.isFile()) {
      fs.copyFileSync(source, target);
      fs.chmodSync(target, stat.mode & 0o777);
    }
  }
}

/**
 * 检查 Docker 可用性并构建固定视觉镜像
 */
function buildImage() {
  const info = spawnSync("docker", ["info"], { stdio: "ignore" });
  if (info.error?.code === "ENOENT") {
    throw new Error("未找到 docker；视觉回归必须在固定容器中运行");
  }
  if (info.status !== 0) {
    throw new Error("Docker daemon 不可用；请先启动 Docker 后重试");
  }
  const result = spawnSync(
    "docker",
    [
      "build",
      "--platform",
      PLATFORM,
      "-f",
      DOCKERFILE,
      "-t",
      IMAGE_TAG,
      ".",
    ],
    { cwd: ROOT, stdio: "inherit", env: process.env },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`视觉测试镜像构建失败（退出码 ${result.status}）`);
  }
}

/**
 * 在固定容器内运行测试，并把失败产物 / 基线候选复制回宿主机
 *
 * @param {{ updateSnapshots: boolean }} options
 */
function runContainer(options) {
  const containerEnv = {
    ...resolveVisualEnv(process.env),
    VISUAL_UPDATE: options.updateSnapshots ? "1" : "0",
  };
  /** @type {string[]} */
  const args = [
    "run",
    "--rm",
    "--init",
    "--platform",
    PLATFORM,
    "--shm-size=1g",
    "--add-host",
    "host.docker.internal:host-gateway",
    "-v",
    `${STAGE_DIR}:/src:ro`,
    "-v",
    `${OUTPUT_DIR}:/out`,
    "-w",
    "/",
  ];
  for (const [key, value] of Object.entries(containerEnv)) {
    args.push("-e", `${key}=${value}`);
  }
  args.push(IMAGE_TAG, "bash", "-lc", CONTAINER_SCRIPT);

  fs.rmSync(OUTPUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  const result = spawnSync("docker", args, {
    cwd: ROOT,
    stdio: "inherit",
    env: process.env,
  });
  if (result.error) throw result.error;
  if (result.signal) return 130;
  return result.status ?? 1;
}

function main() {
  const options = parseVisualArgs(process.argv.slice(2));
  const files = listWorkspaceFiles(ROOT);
  buildImage();
  stageWorkspace(ROOT, STAGE_DIR, files);
  let status = 1;
  try {
    status = runContainer(options);
  } finally {
    fs.rmSync(STAGE_DIR, { recursive: true, force: true });
  }

  const artifactsDir = path.join(OUTPUT_DIR, "artifacts");
  const snapshotsDir = path.join(OUTPUT_DIR, "snapshots");
  if (options.updateSnapshots && status === 0) {
    console.log(`\n视觉基线候选已生成：${path.relative(ROOT, snapshotsDir)}/`);
    console.log(
      "已提交的基线未被修改；请先审查候选截图，再按 tests/visual/README.md 的流程人工更新并重跑 pnpm test:visual。",
    );
  } else if (status !== 0 && fs.existsSync(artifactsDir)) {
    console.error(
      `\n视觉回归失败，Playwright 失败产物已保留在：${path.relative(ROOT, artifactsDir)}/`,
    );
  }
  process.exit(status);
}

if (isMainModule(import.meta.url)) {
  main();
}
