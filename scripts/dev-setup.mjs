#!/usr/bin/env node
/**
 * @file 一键本地开发环境初始化（`pnpm setup`）。
 *
 * 顺序固定为：补齐缺失的 env 文件 → 启动 PostgreSQL / Redis 并等待健康检查
 * → 执行迁移 → 非生产环境 seed。
 *
 * - 已存在的 env 文件不会被覆盖，只补空值；pgAdmin 没有默认口令，
 *   根 `.env` 里 `PGADMIN_DEFAULT_*` 为空时 compose 连只起 postgres 都会拒绝解析
 * - `NODE_ENV=production` 时跳过 seed，避免把演示数据写进生产库
 * - seed 显式带 `SEED_ALLOW_DESTRUCTIVE=true`（该包默认拒绝执行）
 */
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { isMainModule, repoRoot } from "./lib/repo.mjs";

/** 需要从 `.env.example` 初始化的 env 文件（相对仓库根） */
export const ENV_FILES = [
  ".env",
  "apps/admin-api/.env",
  "packages/database/.env",
];

/** 根 `.env` 中 compose 必填、但示例文件留空的默认值 */
const ROOT_ENV_DEFAULTS = {
  PGADMIN_DEFAULT_EMAIL: "admin@example.com",
};

/**
 * 解析 .env 文本为键值表（忽略注释与空行，保留空值）
 *
 * @param {string} content - .env 文件内容
 * @returns {Map<string, string>} 键 → 值
 */
export function parseEnv(content) {
  const entries = new Map();
  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const index = line.indexOf("=");
    if (index === -1) continue;
    entries.set(line.slice(0, index).trim(), line.slice(index + 1));
  }
  return entries;
}

/**
 * 缺失时从示例文件创建 env 文件，并把已有文件的权限收紧到 0600
 *
 * 用 `wx` + mode 一次创建，避免「先复制再 chmod」之间文件全局可读的窗口。
 *
 * @param {string} root - 仓库根目录
 * @param {string} relativePath - 相对仓库根的 env 路径
 * @returns {boolean} 是否新建
 */
export function ensureEnvFile(root, relativePath) {
  const target = path.join(root, relativePath);
  const exists = fs.existsSync(target);
  if (!exists) {
    const example = `${target}.example`;
    if (!fs.existsSync(example)) {
      throw new Error(
        `缺少示例文件 ${relativePath}.example，无法初始化 ${relativePath}`,
      );
    }
    fs.writeFileSync(target, fs.readFileSync(example), {
      mode: 0o600,
      flag: "wx",
    });
    return true;
  }
  // 已有的 .env 可能来自 cp 或旧版本文档，顺手收紧权限
  fs.chmodSync(target, 0o600);
  return false;
}

/**
 * 补齐根 `.env` 中 compose 必填但为空的值
 *
 * pgAdmin 没有默认口令，`${VAR:?}` 会在任何 compose 命令解析文件时直接报错，
 * 哪怕只启动 postgres / redis。缺失时生成随机本地口令并写回，已有值不动。
 *
 * @param {string} root - 仓库根目录
 * @returns {string[]} 本次补写的键名
 */
export function ensureRootEnvDefaults(root) {
  const target = path.join(root, ".env");
  const content = fs.readFileSync(target, "utf8");
  const entries = parseEnv(content);
  const values = new Map();
  if (!entries.get("PGADMIN_DEFAULT_EMAIL")) {
    values.set(
      "PGADMIN_DEFAULT_EMAIL",
      ROOT_ENV_DEFAULTS.PGADMIN_DEFAULT_EMAIL,
    );
  }
  if (!entries.get("PGADMIN_DEFAULT_PASSWORD")) {
    values.set(
      "PGADMIN_DEFAULT_PASSWORD",
      crypto.randomBytes(12).toString("hex"),
    );
  }
  if (values.size === 0) return [];

  let next = content;
  for (const [key, value] of values) {
    const line = `${key}=${value}`;
    const pattern = new RegExp(`^${key}=.*$`, "m");
    next = pattern.test(next)
      ? next.replace(pattern, line)
      : `${next.replace(/\n?$/, "\n")}${line}\n`;
  }
  fs.writeFileSync(target, next, { mode: 0o600 });
  return [...values.keys()];
}

/**
 * 是否应执行 seed
 *
 * 生产环境按安全默认跳过；其余环境显式带破坏性开关执行。
 *
 * @param {string} [nodeEnv] - 当前 NODE_ENV
 * @returns {boolean}
 */
export function shouldSeed(nodeEnv) {
  return nodeEnv !== "production";
}

/**
 * 同步执行命令，失败时抛出带退出码的错误
 *
 * @param {string} command - 可执行文件
 * @param {string[]} args - 参数
 * @param {NodeJS.ProcessEnv} [env] - 子进程环境变量
 */
function run(command, args, env = process.env) {
  console.log(`\n$ ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, {
    cwd: repoRoot(),
    env,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} 失败（退出码 ${result.status ?? "未知"}）`,
    );
  }
}

/**
 * 执行完整初始化流程
 */
function main() {
  const root = repoRoot();

  for (const envFile of ENV_FILES) {
    const created = ensureEnvFile(root, envFile);
    console.log(created ? `✅ 已从示例创建 ${envFile}` : `⏭️  ${envFile} 已存在`);
  }
  const filled = ensureRootEnvDefaults(root);
  if (filled.length > 0) {
    console.log(`🔧 已补齐根 .env 的空值：${filled.join("、")}（本地开发凭据）`);
  }

  run("docker", ["compose", "up", "-d", "--wait", "postgres", "redis"]);
  run("pnpm", ["-F", "@uniplate/database", "migrate"]);

  const nodeEnv = process.env.NODE_ENV ?? "development";
  if (shouldSeed(nodeEnv)) {
    run("pnpm", ["-F", "@uniplate/database", "seed"], {
      ...process.env,
      NODE_ENV: nodeEnv,
      SEED_ALLOW_DESTRUCTIVE: "true",
    });
  } else {
    console.log(`⏭️  NODE_ENV=${nodeEnv}，跳过 seed`);
  }

  console.log(`
🎉 初始化完成
   API：http://localhost:8080 （Swagger：http://localhost:8080/swagger）
   Web：http://localhost:8081
   默认管理员：admin / admin123

下一步：pnpm dev
`);
}

if (isMainModule(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`\n❌ ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  }
}
