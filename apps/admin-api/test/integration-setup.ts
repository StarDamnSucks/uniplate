/**
 * @file 集成测试 setup (vitest setupFiles)
 *
 * 两种模式：
 * - 默认：从 Testcontainers globalSetup 写入的临时文件读取连接信息；
 * - `INTEGRATION_USE_SERVICE=1`：复用 CI service 容器，直接使用 job 注入的
 *   DATABASE_URL / REDIS_URL（schema 由 migrate:deploy 创建）。
 *
 * 设计原则：fail-fast。连接文件缺失、损坏或含 error 时直接抛错，
 * 绝不能回退到 ambient DATABASE_URL —— fixtures 会清空目标库。
 */
import fs from "fs";
import { inject } from "vitest";
import {
  TEST_CONNECTION_FILE_KEY,
  type TestcontainersConnectionConfig,
} from "./integration/helpers/testcontainers-connection";

function fail(message: string): never {
  throw new Error(
    `${message}。集成测试必须通过 Testcontainers 启动独立数据库，` +
      "或在 CI 设置 INTEGRATION_USE_SERVICE=1 并注入测试库连接串；" +
      "不允许回退到 DATABASE_URL，避免 resetDatabase() 清空开发/共享库。",
  );
}

function useServiceDatabase(): boolean {
  return process.env["INTEGRATION_USE_SERVICE"] === "1";
}

// ═══════════════════════ CI service 模式 ═══════════════════════
if (useServiceDatabase()) {
  if (!process.env["DATABASE_URL"] || !process.env["REDIS_URL"]) {
    fail("INTEGRATION_USE_SERVICE=1 时必须显式提供 DATABASE_URL 与 REDIS_URL");
  }
  process.env["INTEGRATION_TEST"] = "true";
  console.log("📋 使用 CI service 数据库（migrate:deploy 已建 schema）");
} else {
  // ═══════════════════════ Testcontainers 模式 ═══════════════════════
  // 路径由 globalSetup 通过 project.provide 注入，每个运行实例各自唯一
  const testConnectionFile = inject(TEST_CONNECTION_FILE_KEY);
  if (!fs.existsSync(testConnectionFile)) {
    fail("未找到 Testcontainers 连接文件");
  }

  let config: TestcontainersConnectionConfig;
  try {
    config = JSON.parse(fs.readFileSync(testConnectionFile, "utf-8"));
  } catch (error) {
    fail(
      `Testcontainers 连接文件无法解析: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  if (config.error) {
    fail(`Testcontainers 启动失败: ${config.error}`);
  }
  if (!config.databaseUrl || !config.redisUrl) {
    fail("Testcontainers 连接文件缺少 databaseUrl/redisUrl");
  }

  process.env["DATABASE_URL"] = config.databaseUrl;
  process.env["REDIS_URL"] = config.redisUrl;
  process.env["INTEGRATION_TEST"] = "true";
  console.log("📋 已从 Testcontainers 加载连接配置");
}
