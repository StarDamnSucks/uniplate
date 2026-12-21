#!/usr/bin/env node
/**
 * @file E2E 并行分片编排
 *
 * 默认按测试文件将测试分成 N 个均衡 shard，并让每个 shard 使用独立的：
 * - PostgreSQL 测试库（默认 uniplate_e2e_shard1..N）
 * - Redis 逻辑库（默认 db 1..N）
 * - API / Web 端口（默认从 18080/18081 开始，每个 shard +10）
 *
 * 每个 shard 内部仍保持 Playwright workers=1，避免共享 admin 会话导致
 * refreshTokenHash 相互覆盖。真正的并行发生在 shard 之间。
 *
 * CI 单 shard 模式：设置 E2E_SHARD_INDEX 和 E2E_SHARD_TOTAL，脚本只运行当前
 * shard；配合 E2E_SKIP_RESET=1 可直接复用 CI 已迁移/seed 的数据库。
 */
import { spawn } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  resolveE2eDatabaseUrl,
  resolveE2eRedisUrl,
} from "../tests/shared/e2e-target.mjs";
import { withBrowsersPath } from "./lib/playwright-browsers.mjs";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const SPEC_DIR = join(ROOT, "tests/e2e");
const CONFIG = "tests/e2e/playwright.config.ts";
const WEIGHTS_FILE = join(SPEC_DIR, "shard-weights.json");

const requestedShards = Number(
  process.env.E2E_SHARDS || process.env.E2E_SHARD_TOTAL || 4,
);
const shardTotal = Number.isFinite(requestedShards)
  ? Math.max(1, requestedShards)
  : 4;
const shardIndex = Number(process.env.E2E_SHARD_INDEX || 0);
const baseApiPort = Number(
  process.env.E2E_API_PORT_BASE || process.env.E2E_API_PORT || 18080,
);
const baseWebPort = Number(
  process.env.E2E_WEB_PORT_BASE || process.env.E2E_WEB_PORT || 18081,
);
const skipReset = process.env.E2E_SKIP_RESET === "1";

/** 当前存活的 shard 子进程，用于信号处理时统一终止 */
const activeChildren = new Set();
let shuttingDown = false;

function handleSignal(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.error(
    `\n收到 ${signal}，正在停止 ${activeChildren.size} 个 shard 子进程...`,
  );
  for (const child of activeChildren) {
    child.kill("SIGTERM");
  }

  const forceTimer = setTimeout(() => {
    for (const child of activeChildren) {
      child.kill("SIGKILL");
    }
    process.exit(130);
  }, 5_000);
  forceTimer.unref();

  const maybeExit = () => {
    const stillRunning = [...activeChildren].some(
      (child) => child.exitCode === null && child.signalCode === null,
    );
    if (!stillRunning) {
      clearTimeout(forceTimer);
      process.exit(130);
    }
  };
  if (activeChildren.size === 0) {
    clearTimeout(forceTimer);
    process.exit(130);
  }
  for (const child of activeChildren) {
    child.once("exit", maybeExit);
  }
}

process.on("SIGINT", () => handleSignal("SIGINT"));
process.on("SIGTERM", () => handleSignal("SIGTERM"));

/** 列出全部 E2E spec 文件（相对仓库根目录） */
function listSpecFiles() {
  return readdirSync(SPEC_DIR)
    .filter((name) => name.endsWith(".spec.ts"))
    .sort()
    .map((name) => `tests/e2e/${name}`);
}

/** 统计文件中的 test() 数量，作为分片负载的近似值 */
function countTests(file) {
  const content = readFileSync(join(ROOT, file), "utf8");
  return (content.match(/^\s*test\s*\(/gm) || []).length || 1;
}

/**
 * 读取可选的实测权重。
 *
 * 权重来自一次稳定的全量运行，按秒记录；文件缺失时回退到 test() 数量。
 * 新增 spec 或大幅修改用例后，可重新生成该文件。
 */
function loadWeights() {
  try {
    const parsed = JSON.parse(readFileSync(WEIGHTS_FILE, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    return parsed;
  } catch {
    return {};
  }
}

/** 获取 spec 的分片权重 */
function weightOf(file, weights) {
  return weights[basename(file)] ?? countTests(file);
}

/**
 * 生成完整权重表：已有权重保留，缺失的按 test() 数量补齐。
 *
 * @param {string[]} specFiles - `tests/e2e/*.spec.ts`
 * @param {Record<string, number>} [existing] - 现有权重
 * @returns {Record<string, number>}
 */
export function buildWeights(specFiles, existing = loadWeights()) {
  return Object.fromEntries(
    specFiles.map((file) => [
      basename(file),
      existing[basename(file)] ?? countTests(file),
    ]),
  );
}

/**
 * 校验权重表与 spec 集合完全一致。
 *
 * 缺失键不得静默回退到 test() 计数，否则新增 spec 不会被发现。
 *
 * @param {string[]} specFiles - `tests/e2e/*.spec.ts`
 * @param {Record<string, number>} weights - 权重表
 */
export function assertWeightsCoverage(specFiles, weights) {
  if (!weights || typeof weights !== "object" || Array.isArray(weights)) {
    throw new Error("权重文件必须是对象");
  }
  for (const [name, value] of Object.entries(weights)) {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
      throw new Error(`权重文件 ${name} 的权重必须是正数`);
    }
  }

  const expected = new Set(specFiles.map((file) => basename(file)));
  const missing = [...expected].filter((name) => !(name in weights));
  const extra = Object.keys(weights).filter((name) => !expected.has(name));

  if (missing.length > 0) {
    throw new Error(
      `权重文件缺少 ${missing.length} 个 spec：${missing.join(", ")}；` +
        "请运行 node scripts/e2e-parallel.mjs --write-weights",
    );
  }
  if (extra.length > 0) {
    throw new Error(
      `权重文件包含 ${extra.length} 个多余键：${extra.join(", ")}；` +
        "请运行 node scripts/e2e-parallel.mjs --write-weights",
    );
  }
}

/**
 * CI 下禁止写权重文件，避免误带 `--write-weights` 时零测试却绿灯。
 *
 * @param {Record<string, string | undefined>} [env]
 */
export function assertWriteWeightsAllowed(env = process.env) {
  if (env.CI) {
    throw new Error(
      "CI 下不允许 --write-weights；请在本地生成并提交权重文件。",
    );
  }
}

/**
 * 按测试数量降序贪心分桶，返回 shard 顺序的文件列表。
 *
 * @param {string[]} files - spec 文件路径
 * @param {number} total - shard 数量
 * @param {Record<string, number>} [weights] - 已读取的实测权重；省略时读磁盘
 * @returns {string[][]} 每个 shard 的文件列表
 */
export function partitionSpecs(files, total, weights = loadWeights()) {
  return partitionBuckets(files, total, weights).map((bucket) => bucket.files);
}

/**
 * 同上，但同时返回每个 shard 的权重合计，供启动摘要打印。
 *
 * @param {string[]} files - spec 文件路径
 * @param {number} total - shard 数量
 * @param {Record<string, number>} [weights] - 已读取的实测权重；省略时读磁盘
 * @returns {Array<{files: string[], weight: number}>} 分桶结果
 */
export function partitionBuckets(files, total, weights = loadWeights()) {
  const buckets = Array.from({ length: total }, () => ({
    files: [],
    weight: 0,
  }));
  const weighted = files
    .map((file) => ({ file, weight: weightOf(file, weights) }))
    .sort((a, b) => b.weight - a.weight || a.file.localeCompare(b.file));

  for (const item of weighted) {
    const bucket = buckets.reduce(
      (min, current) => (current.weight < min.weight ? current : min),
      buckets[0],
    );
    bucket.files.push(item.file);
    bucket.weight += item.weight;
  }

  return buckets;
}

/**
 * 根据运行模式生成分片计划。
 *
 * 全量并行模式（shardIndex=0）要求权重表与 spec 集合完全一致；
 * 单分片模式（shardIndex>0）只运行指定分片，允许权重表不完整，
 * 缺失键由 partitionBuckets() 回退到 test() 数量。
 *
 * @param {string[]} files - `tests/e2e/*.spec.ts`
 * @param {number} total - shard 数量
 * @param {number} [shardIndex] - E2E_SHARD_INDEX，0 表示全量并行
 * @param {Record<string, number>} [weights] - 可选的实测权重
 * @returns {{buckets: Array<{files: string[], weight: number}>, selected: {index: number, files: string[]} | null}}
 */
export function resolveShardPlan(
  files,
  total,
  shardIndex = 0,
  weights = loadWeights(),
) {
  if (!(shardIndex > 0)) {
    assertWeightsCoverage(files, weights);
  }

  const buckets = partitionBuckets(files, total, weights);
  if (shardIndex > 0) {
    if (shardIndex > buckets.length) {
      throw new Error(
        `E2E_SHARD_INDEX=${shardIndex} 超出范围（共 ${buckets.length} 个 shard）`,
      );
    }
    return {
      buckets,
      selected: {
        index: shardIndex,
        files: buckets[shardIndex - 1].files,
      },
    };
  }

  return { buckets, selected: null };
}

/**
 * 校验分片覆盖：任何一个 shard 分不到文件都必须失败。
 *
 * 空 shard 是「零覆盖但绿灯」的门禁假象，必须让 CI 红掉，
 * 而不是只在日志里留一行警告。
 *
 * @param {Array<{files: string[]}>} buckets - 分桶结果
 * @throws {Error} 没有 spec 文件或存在空 shard 时抛出
 */
export function assertShardCoverage(buckets) {
  const totalFiles = buckets.reduce(
    (sum, bucket) => sum + bucket.files.length,
    0,
  );
  if (totalFiles === 0) {
    throw new Error("没有可用的 spec 文件：分片无任何用例可执行");
  }

  const emptyIndices = buckets
    .map((bucket, index) => (bucket.files.length === 0 ? index + 1 : null))
    .filter((index) => index !== null);
  if (emptyIndices.length > 0) {
    throw new Error(
      `${emptyIndices.length}/${buckets.length} 个 shard 零覆盖（空 shard：${emptyIndices.join(", ")}）：` +
        `E2E_SHARDS 大于用例文件数会制造假绿，请下调分片数`,
    );
  }
}

/** 给数据库名追加 shard 后缀，保留原有连接参数 */
export function resolveShardDatabaseUrl(baseUrl, index) {
  const url = new URL(baseUrl);
  const databaseName = url.pathname.replace(/^\//, "");
  url.pathname = `/${databaseName}_shard${index}`;
  return url.toString();
}

/** 使用独立的 Redis 逻辑库，避免菜单缓存、权限缓存和 rotation key 串库 */
export function resolveShardRedisUrl(baseUrl, index) {
  const url = new URL(baseUrl);
  url.pathname = `/${index}`;
  return url.toString();
}

/** 计算 shard 的 API/Web 端口 */
export function resolveShardPorts(index) {
  return {
    apiPort: baseApiPort + (index - 1) * 10,
    webPort: baseWebPort + (index - 1) * 10,
  };
}

/**
 * 构造单个 shard 子进程的环境变量
 *
 * 多个 shard 同时为同一个 admin-web 项目启动 Vite dev server，Vite 8 的
 * command lock 会拒绝第二个进程，因此分片模式必须显式绕过该锁。
 *
 * @param {NodeJS.ProcessEnv} baseEnv - 父进程环境变量
 * @param {number} index - shard 序号（从 1 开始）
 * @param {number} total - shard 总数
 * @param {{ apiPort: number, webPort: number, databaseUrl: string, redisUrl: string }} targets - 该 shard 的端口与连接串
 * @returns {NodeJS.ProcessEnv}
 */
export function buildShardEnv(baseEnv, index, total, targets) {
  return {
    ...baseEnv,
    E2E_SHARD_INDEX: String(index),
    E2E_SHARD_TOTAL: String(total),
    E2E_API_PORT: String(targets.apiPort),
    E2E_WEB_PORT: String(targets.webPort),
    E2E_DATABASE_URL: targets.databaseUrl,
    E2E_REDIS_URL: targets.redisUrl,
    REDIS_URL: targets.redisUrl,
    // 各 shard 共用 admin-web 目录，不加此开关时只有第一个 Vite 能启动。
    E2E_VITE_BYPASS_LOCK: "1",
  };
}

/** 隐藏连接串中的密码，避免日志泄露 */
function maskUrl(value) {
  if (!value) return "(未设置)";
  try {
    const url = new URL(value);
    if (url.password) url.password = "***";
    return url.toString();
  } catch {
    return "(无效连接串)";
  }
}

/** 执行子进程并等待结束 */
function run(command, args, options = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd: ROOT,
      stdio: "inherit",
      ...options,
    });
    activeChildren.add(child);
    child.on("error", (error) => {
      activeChildren.delete(child);
      reject(error);
    });
    child.on("exit", (code, signal) => {
      activeChildren.delete(child);
      if (code === 0) {
        resolvePromise();
      } else {
        reject(
          new Error(
            `${command} ${args.join(" ")} 退出失败（code=${code}, signal=${signal ?? "none"}）`,
          ),
        );
      }
    });
  });
}

/** 运行单个 shard：可选重置数据库，然后执行 Playwright */
async function runShard(files, index, total) {
  if (files.length === 0) {
    // 空 shard 不能静默成功：绿灯但零覆盖会让 CI 误以为该分片跑过了。
    throw new Error(
      `[shard ${index}/${total}] 没有分到任何 spec 文件（零覆盖）；` +
        `请检查 E2E_SHARDS 是否大于用例文件数`,
    );
  }

  console.log(
    `[shard ${index}/${total}] 开始，${files.length} 个文件，数据库 ${maskUrl(resolveE2eDatabaseUrl())}`,
  );

  if (!skipReset) {
    await run("node", ["scripts/e2e-reset.mjs"], {
      env: {
        ...process.env,
        // 父进程已统一生成一次 Prisma Client，避免并发写生成物
        E2E_SKIP_GENERATE: "1",
      },
    });
  }

  await run(
    "pnpm",
    [
      "exec",
      "playwright",
      "test",
      `--config=${CONFIG}`,
      ...files,
    ],
    { env: withBrowsersPath(process.env) },
  );
  console.log(`[shard ${index}/${total}] 完成`);
}

async function main() {
  const allFiles = listSpecFiles();

  if (process.argv.includes("--write-weights")) {
    assertWriteWeightsAllowed();
    const weights = buildWeights(allFiles);
    writeFileSync(WEIGHTS_FILE, `${JSON.stringify(weights, null, 2)}\n`);
    console.log(`✅ 已写入 ${Object.keys(weights).length} 个权重`);
    return;
  }

  // 只读一次权重：此前在摘要循环里对每个文件重新读磁盘 JSON。
  const weights = loadWeights();
  const { buckets, selected } = resolveShardPlan(
    allFiles,
    shardTotal,
    shardIndex,
    weights,
  );
  const groups = buckets.map((bucket) => bucket.files);

  // 单 shard 模式：CI matrix 或调试单个 shard
  if (selected) {
    await runShard(selected.files, selected.index, groups.length);
    return;
  }

  console.log(
    `🚀 E2E 并行分片：${shardTotal} 个 shard，${allFiles.length} 个 spec 文件`,
  );
  for (let index = 1; index <= buckets.length; index += 1) {
    const bucket = buckets[index - 1];
    const emptyMark = bucket.files.length === 0 ? " ⚠️ 空 shard（零覆盖）" : "";
    console.log(
      `  shard ${index}: ${bucket.files.length} 个文件（权重 ${bucket.weight}）${emptyMark}`,
    );
  }
  // 覆盖门禁：空 shard 直接失败，绝不让「零覆盖」以绿灯收场
  assertShardCoverage(buckets);

  if (!skipReset) {
    const baseDatabaseUrl = resolveE2eDatabaseUrl();
    // 只生成一次 Prisma Client；各 shard 的 db push 使用 --skip-generate
    await run("pnpm", ["-F", "@uniplate/database", "generate"], {
      env: { ...process.env, DATABASE_URL: baseDatabaseUrl },
      stdio: "ignore",
    });
  }

  // 只接受测试专用变量，禁止回退到业务 REDIS_URL（可能指向开发/生产实例）
  const baseRedisUrl =
    process.env.E2E_REDIS_URL_BASE ?? resolveE2eRedisUrl();

  const children = groups.map((files, offset) => {
    const index = offset + 1;
    const { apiPort, webPort } = resolveShardPorts(index);
    const shardRedisUrl = resolveShardRedisUrl(baseRedisUrl, index);
    const childEnv = buildShardEnv(process.env, index, groups.length, {
      apiPort,
      webPort,
      databaseUrl: resolveShardDatabaseUrl(resolveE2eDatabaseUrl(), index),
      redisUrl: shardRedisUrl,
    });

    return new Promise((resolvePromise, reject) => {
      const child = spawn(process.execPath, ["scripts/e2e-parallel.mjs"], {
        cwd: ROOT,
        env: childEnv,
        stdio: "inherit",
      });
      activeChildren.add(child);
      child.on("error", (error) => {
        activeChildren.delete(child);
        reject(error);
      });
      child.on("exit", (code) => {
        activeChildren.delete(child);
        if (code === 0) {
          resolvePromise();
        } else {
          reject(new Error(`shard ${index} 失败（exit=${code}）`));
        }
      });
    });
  });

  const results = await Promise.allSettled(children);
  const failures = results.filter((result) => result.status === "rejected");
  if (failures.length > 0) {
    throw new Error(
      failures
        .map((result) => result.reason?.message ?? String(result.reason))
        .join("; "),
    );
  }
  console.log("✅ 全部 shard 通过");
}

const isMain =
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMain) {
  main().catch((error) => {
    console.error(`❌ 并行 E2E 失败：${error.message}`);
    process.exit(1);
  });
}
