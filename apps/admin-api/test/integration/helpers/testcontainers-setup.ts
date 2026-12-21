/**
 * @file Testcontainers 全局 Setup（vitest globalSetup）
 *
 * 自动启动 PostgreSQL 16 + Redis 7 容器，运行 Prisma 迁移，
 * 通过临时文件将连接信息传递给测试 worker 进程。
 *
 * 无需 Docker Compose，无需手动启动任何服务。
 *
 * 使用方式：
 *   在 vitest.config.ts 的 test.globalSetup 中引用本文件。
 *
 * 生命周期：
 *   setup() → 启动容器 + 迁移 → 写入临时文件
 *   teardown() → 停止容器 + 清理临时文件
 */

import {
  GenericContainer,
  Network,
  type StartedTestContainer,
  type StartedNetwork,
  Wait,
} from "testcontainers";
import path from "path";
import fs from "fs";
import type { TestProject } from "vitest/node";
import { execPsqlWithRetry } from "./psql-retry";
import {
  TEST_CONNECTION_FILE_KEY,
  createTestConnectionFilePath,
  removeTestConnectionFile,
  writeTestConnectionFile,
} from "./testcontainers-connection";

// ─── 常量 ───

/** migrations 目录（process.cwd() ≈ apps/admin-api，此处不可使用 __dirname） */
const MIGRATIONS_DIR = path.resolve(
  process.cwd(),
  "../../packages/database/prisma/migrations",
);

const PG_IMAGE = "postgres:16-alpine";
const REDIS_IMAGE = "redis:7-alpine";
const PG_USER = "user";
const PG_PASSWORD = "password";
const PG_DB = "uniplate_itest";

// ─── 容器引用（供 teardown 使用） ───

let pgContainer: StartedTestContainer;
let redisContainer: StartedTestContainer;
let network: StartedNetwork;

// ═══════════════════════════════════════════════════════════════════
// setup() — vitest globalSetup 入口
// ═══════════════════════════════════════════════════════════════════

export async function setup(
  project: Pick<TestProject, "provide">,
): Promise<() => Promise<void>> {
  // 每次运行生成独立连接文件，并通过 Vitest 上下文把路径传给 worker；
  // teardown 只持有并清理本次 setup 创建的文件，不能使用全局固定路径。
  const testConnectionFile = createTestConnectionFilePath();
  project.provide(TEST_CONNECTION_FILE_KEY, testConnectionFile);

  // CI 使用 workflow service 容器：跳过 Testcontainers，复用 migrate:deploy 建好的库
  if (process.env["INTEGRATION_USE_SERVICE"] === "1") {
    const databaseUrl = process.env["DATABASE_URL"];
    const redisUrl = process.env["REDIS_URL"];
    if (!databaseUrl || !redisUrl) {
      throw new Error(
        "INTEGRATION_USE_SERVICE=1 时必须提供 DATABASE_URL 与 REDIS_URL",
      );
    }
    writeTestConnectionFile(testConnectionFile, { databaseUrl, redisUrl });
    console.log("🐳 复用 CI service 数据库，跳过 Testcontainers\n");
    return async () => {
      removeTestConnectionFile(testConnectionFile);
    };
  }

  console.log("\n🐳 启动 Testcontainers...");

  try {
    // 1. 创建独立网络
    network = await new Network().start();
    console.log("  ✅ 网络已创建");

    // 2. 启动 PostgreSQL 16
    pgContainer = await new GenericContainer(PG_IMAGE)
      .withNetwork(network)
      .withNetworkAliases("postgres")
      .withEnvironment({
        POSTGRES_USER: PG_USER,
        POSTGRES_PASSWORD: PG_PASSWORD,
        POSTGRES_DB: PG_DB,
      })
      .withExposedPorts(5432)
      .withWaitStrategy(
        Wait.forAll([
          // postgres 官方镜像初始化时会先启动一个只监听 unix socket 的临时实例，
          // 并打印一次 "ready to accept connections"；初始化脚本结束后会重启为
          // 正式实例。必须等到第二次日志（正式实例）才能接受 TCP 连接。
          Wait.forLogMessage(
            "database system is ready to accept connections",
            2,
          ),
          // 同时确认容器内 5432 端口已监听，避免日志已出现但端口未就绪
          Wait.forListeningPorts(),
        ]),
      )
      .withStartupTimeout(60_000)
      .start();
    console.log("  ✅ PostgreSQL 16 已启动");

    // 3. 启动 Redis 7
    redisContainer = await new GenericContainer(REDIS_IMAGE)
      .withNetwork(network)
      .withNetworkAliases("redis")
      .withExposedPorts(6379)
      .withWaitStrategy(Wait.forLogMessage("Ready to accept connections", 1))
      .withStartupTimeout(30_000)
      .start();
    console.log("  ✅ Redis 7 已启动");

    // 4. 构建连接 URL
    const pgPort = pgContainer.getMappedPort(5432);
    const redisPort = redisContainer.getMappedPort(6379);

    const databaseUrl = `postgresql://${PG_USER}:${PG_PASSWORD}@localhost:${pgPort}/${PG_DB}`;
    const redisUrl = `redis://localhost:${redisPort}`;

    console.log(
      `  📋 DATABASE_URL: postgresql://${PG_USER}:****@localhost:${pgPort}/${PG_DB}`,
    );
    console.log(`  📋 REDIS_URL: ${redisUrl}`);

    // 5. 写入临时文件（globalSetup → workers 跨进程通信）
    writeTestConnectionFile(testConnectionFile, { databaseUrl, redisUrl });

    // 6. 设置环境变量（当前进程 + 子进程继承）
    process.env["DATABASE_URL"] = databaseUrl;
    process.env["REDIS_URL"] = redisUrl;
    process.env["INTEGRATION_TEST"] = "true";

    // 7. 运行 Prisma 迁移
    await runMigrations(databaseUrl);

    console.log("🐳 Testcontainers 就绪\n");
  } catch (err: any) {
    console.error("❌ Testcontainers 启动失败:", err.message);
    // 写入错误标记供 worker 诊断，但必须让整轮失败：
    // 若静默继续，worker 会退回 process.env.DATABASE_URL 并对该库执行
    // resetDatabase()（DELETE 全表），可能清空开发/共享测试库。
    writeTestConnectionFile(testConnectionFile, { error: err.message });
    process.env["INTEGRATION_TEST"] = "false";
    await pgContainer?.stop().catch(() => undefined);
    await redisContainer?.stop().catch(() => undefined);
    await network?.stop().catch(() => undefined);
    throw new Error(
      `Testcontainers 启动失败，已中止集成测试（避免误用 DATABASE_URL 清库）: ${err.message}`,
    );
  }

  // 返回 teardown 函数
  return async () => {
    console.log("\n🛑 停止 Testcontainers...");
    try {
      await pgContainer?.stop();
      console.log("  ✅ PostgreSQL 已停止");
    } catch (e: any) {
      console.warn("  ⚠️  PostgreSQL 停止失败:", e.message);
    }
    try {
      await redisContainer?.stop();
      console.log("  ✅ Redis 已停止");
    } catch (e: any) {
      console.warn("  ⚠️  Redis 停止失败:", e.message);
    }
    try {
      await network?.stop();
      console.log("  ✅ 网络已清理");
    } catch (e: any) {
      console.warn("  ⚠️  网络清理失败:", e.message);
    }
    removeTestConnectionFile(testConnectionFile);
    console.log("🛑 Testcontainers 已清理\n");
  };
}

// ═══════════════════════════════════════════════════════════════════
// Prisma 迁移（容器内 psql -f 执行，兼容 VS Code 沙箱环境）
//
// 将迁移文件串联后复制到 PostgreSQL 容器中，通过 psql 执行。
// 不使用 npx prisma migrate deploy（execSync 在沙箱中不可用）。
// ═══════════════════════════════════════════════════════════════════

async function runMigrations(_databaseUrl: string): Promise<void> {
  if (!fs.existsSync(MIGRATIONS_DIR)) {
    console.warn("  ⚠️  迁移目录不存在: " + MIGRATIONS_DIR);
    return;
  }

  const dirs = fs
    .readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith("."))
    .map((d) => ({
      name: d.name,
      path: path.join(MIGRATIONS_DIR, d.name, "migration.sql"),
    }))
    .filter((d) => fs.existsSync(d.path))
    // 必须按目录名排序；readdirSync 顺序不保证，乱序会导致 ALTER 先于 CREATE 执行
    .sort((a, b) => a.name.localeCompare(b.name));

  if (dirs.length === 0) {
    console.log("  📋 无迁移文件");
    return;
  }

  console.log(`\n  🔄 运行迁移（容器内 psql -f，共 ${dirs.length} 个文件）...`);

  // 串联所有迁移 SQL 为一个文件
  const allSQL = dirs
    .map((d) => {
      const sql = fs.readFileSync(d.path, "utf-8").trim();
      return `-- ===== ${d.name} =====\n${sql}`;
    })
    .join("\n\n");

  // 复制到容器内
  const containerPath = "/tmp/itest_migrations.sql";
  await pgContainer.copyContentToContainer([
    { content: allSQL, target: containerPath },
  ]);

  const psqlArgs = buildMigrationPsqlArgs(containerPath);

  // 脚本以单事务执行，失败会整体回滚；仅连接类错误可安全地整段重试，
  // SQL/迁移错误立即抛出，不会留下半成品 DDL 撞 already exists。
  const result = await execPsqlWithRetry(() => pgContainer.exec(psqlArgs));
  const retryNote =
    result.attempts > 1 ? `，重试 ${result.attempts - 1} 次` : "";
  console.log(`  ✅ 迁移完成 (${dirs.length} 个文件${retryNote})`);
}

/**
 * 构造在容器内执行迁移的 psql 参数。
 *
 * 使用 -h localhost 强制 TCP 连接，避免 Unix socket 竞争；
 * --single-transaction 让整段迁移要么全部提交，要么全部回滚，
 * 因此连接类错误后的整段重试不会重复执行已成功的 DDL。
 *
 * @param containerPath 容器内串联后的迁移 SQL 文件路径
 * @returns psql 命令与参数列表
 */
export function buildMigrationPsqlArgs(containerPath: string): string[] {
  return [
    "psql",
    "-h",
    "localhost",
    "-U",
    PG_USER,
    "-d",
    PG_DB,
    "-v",
    "ON_ERROR_STOP=1",
    "--single-transaction",
    "--quiet",
    "-f",
    containerPath,
  ];
}
