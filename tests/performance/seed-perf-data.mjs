#!/usr/bin/env node
/**
 * @file 独立 perf 环境的数据准备
 *
 * 把 `uniplate_perf` 建造成可压测的数据规模：迁移 → 基础 seed → 批量灌入
 * 部门、用户、操作日志与登录日志。E2E 级的小数据集测不出 p99，这个脚本
 * 就是为了让 k6 的列表 / 深分页 / 日志查询有真实行数。
 *
 * 安全护栏：
 * - 数据库名必须包含 `perf`，否则拒绝执行（`PERF_SEED_ALLOW_NON_PERF_DB=1` 可显式放开）；
 * - `PERF_SEED_RESET=1` 会 DROP SCHEMA public，只在 perf 库上使用；
 * - Redis 默认不清理 db0，只有 `PERF_ALLOW_REDIS_DB0=1` 才允许。
 *
 * 用法：
 *   DATABASE_URL=postgresql://user:password@localhost:5432/uniplate_perf \
 *     PERF_SEED_RESET=1 node tests/performance/seed-perf-data.mjs
 *
 * 可调规模（默认值对应 issue #407 的建议规模）：
 *   PERF_DEPTS / PERF_USERS / PERF_OPERATION_LOGS / PERF_LOGIN_LOGS
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const DATABASE_PACKAGE = path.join(ROOT, "packages", "database");
const PRISMA_CLI = path.join(
  DATABASE_PACKAGE,
  "node_modules",
  "prisma",
  "build",
  "index.js",
);
const MIGRATE_SCRIPT = path.join(DATABASE_PACKAGE, "scripts", "migrate.mjs");
const requireFromDatabase = createRequire(
  path.join(DATABASE_PACKAGE, "package.json"),
);

const { PrismaClient } = requireFromDatabase("@prisma/client");
const bcrypt = requireFromDatabase("bcryptjs");

/** 批量写入的行数：太大容易触发参数上限，太小则慢 */
const BATCH_SIZE = 5_000;

/** 临时用户统一密码（仅 perf 环境） */
const PERF_PASSWORD = "Perf12345";

/**
 * 读取非负整数环境变量
 *
 * @param {string} name - 环境变量名
 * @param {number} fallback - 默认值
 * @returns {number} 解析结果
 */
function intEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${name} 必须是非负整数，当前为：${raw}`);
  }
  return value;
}

/**
 * 从环境变量或 packages/database/.env 解析 DATABASE_URL
 *
 * @returns {string} 数据库连接串
 */
function resolveDatabaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const envPath = path.join(DATABASE_PACKAGE, ".env");
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
      const matched = line.match(/^\s*DATABASE_URL\s*=\s*(.+?)\s*$/);
      if (matched) return matched[1].replace(/^["']|["']$/g, "");
    }
  }
  throw new Error(
    "未找到 DATABASE_URL：请显式传入，或先准备 packages/database/.env",
  );
}

/**
 * 校验目标是 perf 库并返回数据库名
 *
 * @param {string} databaseUrl - 连接串
 * @returns {string} 数据库名
 */
function assertPerfDatabase(databaseUrl) {
  const name = new URL(databaseUrl).pathname.replace(/^\//, "");
  if (!name) throw new Error(`连接串缺少数据库名：${databaseUrl}`);
  const allowed =
    /perf/i.test(name) || process.env.PERF_SEED_ALLOW_NON_PERF_DB === "1";
  if (!allowed) {
    throw new Error(
      `拒绝写入非 perf 数据库「${name}」。请使用 uniplate_perf，` +
        "或在确认目标后设置 PERF_SEED_ALLOW_NON_PERF_DB=1。",
    );
  }
  return name;
}

/**
 * 连接维护库，确保目标数据库存在
 *
 * @param {string} databaseUrl - 目标连接串
 * @param {string} databaseName - 目标数据库名
 */
async function ensureDatabase(databaseUrl, databaseName) {
  const maintenanceUrl = new URL(databaseUrl);
  maintenanceUrl.pathname = "/postgres";

  const prisma = new PrismaClient({
    datasources: { db: { url: maintenanceUrl.toString() } },
  });
  try {
    const rows = await prisma.$queryRawUnsafe(
      "SELECT 1 FROM pg_database WHERE datname = $1",
      databaseName,
    );
    if (rows.length === 0) {
      if (!/^[A-Za-z0-9_]+$/.test(databaseName)) {
        throw new Error(`非法数据库名：${databaseName}`);
      }
      await prisma.$executeRawUnsafe(`CREATE DATABASE "${databaseName}"`);
      console.log(`🆕 已创建 perf 数据库：${databaseName}`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

/**
 * 重建 public schema 并安装扩展
 *
 * 只在 PERF_SEED_RESET=1 时调用；短生命周期连接用完即断开，避免
 * DROP SCHEMA 后 Prisma 缓存里的 citext 类型 OID 失效。
 *
 * @param {string} databaseUrl - 目标连接串
 */
async function resetSchema(databaseUrl) {
  const prisma = new PrismaClient({
    datasources: { db: { url: databaseUrl } },
  });
  try {
    await prisma.$executeRawUnsafe("DROP SCHEMA IF EXISTS public CASCADE");
    await prisma.$executeRawUnsafe("CREATE SCHEMA public");
    await prisma.$executeRawUnsafe("CREATE EXTENSION IF NOT EXISTS pg_trgm");
    await prisma.$executeRawUnsafe("CREATE EXTENSION IF NOT EXISTS citext");
    console.log("🧹 已重建 public schema");
  } finally {
    await prisma.$disconnect();
  }
}

/**
 * 以当前 Node 运行子进程并透传输出
 *
 * @param {string[]} args - Node 参数
 * @param {object} options - spawnSync 选项
 */
function runNode(args, options) {
  const result = spawnSync(process.execPath, args, {
    stdio: "inherit",
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`子进程失败（退出码 ${result.status}）：${args.join(" ")}`);
  }
}

/**
 * 打印带总量的进度
 *
 * @param {string} label - 阶段名
 * @param {number} done - 已完成
 * @param {number} total - 总量
 */
function report(label, done, total) {
  const percent = total === 0 ? 100 : Math.floor((done / total) * 100);
  console.log(`  ${label}: ${done}/${total}（${percent}%）`);
}

/**
 * 清理上一轮未完成的中途数据
 *
 * 只有用户表没有 perf 数据时才调用，避免误删完整数据集。
 *
 * @param {import("@prisma/client").PrismaClient} prisma - 客户端
 */
async function cleanupPartialData(prisma) {
  // 顺序受外键约束：用户角色 → 用户 → 部门（部门树自引用在同一语句内可一起删）
  const users = await prisma.sysUser.findMany({
    where: { username: { startsWith: "perf_user_" } },
    select: { userId: true },
  });
  const userIds = users.map((user) => user.userId);
  const userRoles = await prisma.sysUserRole.deleteMany({
    where: { userId: { in: userIds } },
  });
  const deletedUsers = await prisma.sysUser.deleteMany({
    where: { userId: { in: userIds } },
  });
  const depts = await prisma.sysDept.deleteMany({
    where: { deptName: { startsWith: "性能部门" } },
  });
  const roles = await prisma.sysRole.deleteMany({
    where: { roleKey: { startsWith: "perf_role_" } },
  });
  if (
    userRoles.count > 0 ||
    deletedUsers.count > 0 ||
    depts.count > 0 ||
    roles.count > 0
  ) {
    console.log(
      `🧹 清理中途残留：用户 ${deletedUsers.count}、部门 ${depts.count}、角色 ${roles.count}`,
    );
  }
}

/**
 * 灌入 perf 数据集
 *
 * @param {import("@prisma/client").PrismaClient} prisma - 客户端
 */
async function generateData(prisma) {
  const deptCount = intEnv("PERF_DEPTS", 500);
  const userCount = intEnv("PERF_USERS", 10_000);
  const operationLogCount = intEnv("PERF_OPERATION_LOGS", 1_000_000);
  const loginLogCount = intEnv("PERF_LOGIN_LOGS", 200_000);

  const existingUsers = await prisma.sysUser.count({
    where: { username: { startsWith: "perf_user_" } },
  });
  if (existingUsers > 0) {
    console.log(
      `⏭️  已存在 ${existingUsers} 个 perf 用户，跳过灌数（需要重建请加 PERF_SEED_RESET=1）`,
    );
    return;
  }
  await cleanupPartialData(prisma);

  // ── 部门：10 个一级 + 其余挂在随机一级下，形成两层树 ──
  const topCount = Math.min(10, deptCount);
  if (topCount > 0) {
    await prisma.sysDept.createMany({
      data: Array.from({ length: topCount }, (_, index) => ({
        parentId: 1n,
        ancestors: "0,1",
        deptName: `性能部门${index}`,
        orderNum: index,
        status: 1,
      })),
    });
    const tops = await prisma.sysDept.findMany({
      where: { deptName: { startsWith: "性能部门" }, parentId: 1n },
      select: { deptId: true },
    });
    const children = deptCount - topCount;
    if (children > 0) {
      await prisma.sysDept.createMany({
        data: Array.from({ length: children }, (_, index) => {
          const parent = tops[index % tops.length];
          return {
            parentId: parent.deptId,
            ancestors: `0,1,${parent.deptId.toString()}`,
            deptName: `性能部门子${index}`,
            orderNum: index,
            status: 1,
          };
        }),
      });
    }
    console.log(`🏢 部门：${deptCount}`);
  }

  const deptIds = (
    await prisma.sysDept.findMany({
      where: { deptName: { startsWith: "性能部门" } },
      select: { deptId: true },
    })
  ).map((row) => row.deptId);

  // ── 用户：共享同一个 bcrypt hash，避免 1 万次哈希 ──
  const passwordHash = bcrypt.hashSync(PERF_PASSWORD, 10);
  for (let start = 0; start < userCount; start += BATCH_SIZE) {
    const end = Math.min(start + BATCH_SIZE, userCount);
    await prisma.sysUser.createMany({
      data: Array.from({ length: end - start }, (_, offset) => {
        const index = start + offset;
        return {
          deptId: deptIds.length > 0 ? deptIds[index % deptIds.length] : null,
          username: `perf_user_${index}`,
          nickname: `性能用户${index}`,
          email: `perf_user_${index}@example.com`,
          phoneNumber: `138${String(index).padStart(8, "0")}`,
          password: passwordHash,
          status: 1,
        };
      }),
    });
    report("用户", end, userCount);
  }

  const users = await prisma.sysUser.findMany({
    where: { username: { startsWith: "perf_user_" } },
    select: { userId: true, username: true, deptId: true },
    orderBy: { userId: "asc" },
  });

  const commonRole = await prisma.sysRole.findFirst({
    where: { roleKey: "common" },
    select: { roleId: true },
  });
  if (commonRole) {
    for (let start = 0; start < users.length; start += BATCH_SIZE) {
      const end = Math.min(start + BATCH_SIZE, users.length);
      await prisma.sysUserRole.createMany({
        data: users.slice(start, end).map((user) => ({
          userId: user.userId,
          roleId: commonRole.roleId,
        })),
        skipDuplicates: true,
      });
    }
    console.log(`🔗 用户角色关联：${users.length}`);
  }

  // ── 额外角色：写场景的「角色授权」分散到多个角色，避免所有 VU 抢同一行 ──
  const roleCount = intEnv("PERF_ROLES", 10);
  for (let index = 0; index < roleCount; index += 1) {
    await prisma.sysRole.create({
      data: {
        roleName: `性能角色${index}`,
        roleKey: `perf_role_${index}`,
        roleSort: 100 + index,
        dataScope: 1,
        status: 1,
      },
    });
  }
  console.log(`🎭 性能角色：${roleCount}`);

  // ── 操作日志：时间摊在最近 180 天，覆盖时间倒序索引 ──
  const now = Date.now();
  const timeSpan = 180 * 24 * 60 * 60 * 1000;
  const modules = ["用户管理", "角色管理", "菜单管理", "登录"];
  for (let start = 0; start < operationLogCount; start += BATCH_SIZE) {
    const end = Math.min(start + BATCH_SIZE, operationLogCount);
    await prisma.sysOperationLog.createMany({
      data: Array.from({ length: end - start }, (_, offset) => {
        const index = start + offset;
        const user = users[index % users.length];
        return {
          businessType: [1, 2, 3, 10][index % 4],
          requestMethod: index % 5,
          requestModule: modules[index % modules.length],
          requestUrl: `/perf/${index % 100}`,
          calledMethod: "perf",
          operatorType: 1,
          userId: user ? user.userId : 1n,
          username: user ? String(user.username) : "perf_user_0",
          operatorIp: `10.0.${Math.floor(index / 65536) % 255}.${index % 255}`,
          deptId: user && user.deptId ? user.deptId : 1n,
          deptName: "性能部门",
          operationParam: `{"id":${index}}`,
          operationResult: "ok",
          status: index % 50 === 0 ? 0 : 1,
          costTime: index % 50,
          operationTime: new Date(now - ((index * 7919) % timeSpan)),
        };
      }),
    });
    if (end % (BATCH_SIZE * 20) === 0 || end === operationLogCount) {
      report("操作日志", end, operationLogCount);
    }
  }

  // ── 登录日志 ──
  for (let start = 0; start < loginLogCount; start += BATCH_SIZE) {
    const end = Math.min(start + BATCH_SIZE, loginLogCount);
    await prisma.sysLoginInfo.createMany({
      data: Array.from({ length: end - start }, (_, offset) => {
        const index = start + offset;
        const user = users[index % users.length];
        return {
          username: user ? String(user.username) : "perf_user_0",
          ipAddress: `10.0.${Math.floor(index / 65536) % 255}.${index % 255}`,
          loginLocation: "内网IP",
          browser: "k6",
          operationSystem: "k6",
          status: index % 30 === 0 ? 0 : 1,
          msg: index % 30 === 0 ? "密码错误" : "登录成功",
          loginTime: new Date(now - ((index * 104729) % timeSpan)),
        };
      }),
    });
    if (end % (BATCH_SIZE * 20) === 0 || end === loginLogCount) {
      report("登录日志", end, loginLogCount);
    }
  }

  // 让优化器拿到新统计信息，否则首次压测会误判执行计划
  for (const table of [
    "sys_dept",
    "sys_user",
    "sys_user_role",
    "sys_operation_log",
    "sys_login_info",
  ]) {
    await prisma.$executeRawUnsafe(`ANALYZE "${table}"`);
  }
  console.log("📊 已更新统计信息（ANALYZE）");
}

/**
 * 清理 perf Redis 逻辑库
 *
 * 默认拒绝 db0：开发环境的缓存和限流都在那里。
 */
async function flushRedis() {
  const redisUrl = process.env.PERF_REDIS_URL || process.env.REDIS_URL;
  if (!redisUrl) {
    console.log("⏭️  未配置 Redis，跳过缓存清理");
    return;
  }
  const parsed = new URL(redisUrl);
  const dbIndex = Number(parsed.pathname.replace(/^\//, "") || 0);
  if (dbIndex === 0 && process.env.PERF_ALLOW_REDIS_DB0 !== "1") {
    console.log("⏭️  拒绝清理 Redis db0（需要 PERF_ALLOW_REDIS_DB0=1）");
    return;
  }

  const Redis = requireFromDatabase("ioredis");
  const redis = new Redis(redisUrl, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
  });
  try {
    await redis.connect();
    await redis.flushdb();
    console.log(`🧹 已清空 perf Redis：${parsed.host}${parsed.pathname || "/0"}`);
  } finally {
    redis.disconnect();
  }
}

async function main() {
  const databaseUrl = resolveDatabaseUrl();
  const databaseName = assertPerfDatabase(databaseUrl);
  console.log(`🎯 目标数据库：${databaseName}`);

  await ensureDatabase(databaseUrl, databaseName);

  if (process.env.PERF_SEED_RESET === "1") {
    await resetSchema(databaseUrl);
  }

  const childEnv = {
    ...process.env,
    DATABASE_URL: databaseUrl,
    NODE_ENV: process.env.NODE_ENV || "test",
    SEED_ALLOW_DESTRUCTIVE: process.env.SEED_ALLOW_DESTRUCTIVE || "true",
    // 直接调用 Prisma CLI 时不会自动注入 workspace 的 .bin，而 `db seed`
    // 需要找到 ts-node
    PATH: [
      path.join(DATABASE_PACKAGE, "node_modules", ".bin"),
      path.join(ROOT, "node_modules", ".bin"),
      process.env.PATH || "",
    ].join(path.delimiter),
  };

  console.log("🚚 执行数据库迁移");
  runNode([MIGRATE_SCRIPT], { cwd: ROOT, env: childEnv });

  if (process.env.PERF_SKIP_BASE_SEED !== "1") {
    console.log("🌱 执行基础 seed");
    runNode([PRISMA_CLI, "db", "seed"], {
      cwd: DATABASE_PACKAGE,
      env: childEnv,
    });
  }

  const prisma = new PrismaClient({
    datasources: { db: { url: databaseUrl } },
  });
  try {
    await generateData(prisma);
    const counts = await prisma.$queryRawUnsafe(
      'SELECT (SELECT count(*) FROM sys_user) AS users, (SELECT count(*) FROM sys_operation_log) AS operation_logs, (SELECT count(*) FROM sys_login_info) AS login_logs',
    );
    console.log("✅ perf 数据准备完成：", counts[0]);
  } finally {
    await prisma.$disconnect();
  }

  await flushRedis();
}

main().catch((error) => {
  console.error("✖ perf 数据准备失败：", error);
  process.exit(1);
});
