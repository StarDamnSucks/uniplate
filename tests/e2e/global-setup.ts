/**
 * @file Playwright 全局 Setup
 *
 * 生命周期：在所有测试文件之前执行一次，不受 worker 数影响。
 * 清理 test-results 目录，避免残留文件干扰。
 * 注意：API 和前端 dev server 由 playwright.config.ts 的 webServer 配置自动启动和等待，
 * globalSetup 在 webServer 之前执行，因此这里不主动检查 API。
 */

import { type FullConfig } from "@playwright/test";
import { existsSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { E2E_API_URL } from "../shared/e2e-env";

/**
 * 复用已启动的 API 时，确认它是测试环境而不是连着开发库的 pnpm dev:api。
 * API 仅在 NODE_ENV=test 时返回 X-Uniplate-E2E: 1。
 * 使用 /health/live 而非 /health/ready：这里只校验目标环境与进程存活，
 * 不应因 DB/Redis 暂时不可用而阻断复用校验。
 */
async function assertReusableApiIsTest(): Promise<void> {
  if (process.env["E2E_REUSE_API"] !== "1") return;
  let response: Response;
  try {
    response = await fetch(`${E2E_API_URL}/health/live`, {
      signal: AbortSignal.timeout(5_000),
    });
  } catch (error) {
    throw new Error(
      `E2E_REUSE_API=1 但无法连接 ${E2E_API_URL}/health/live: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  if (response.headers.get("x-uniplate-e2e") !== "1") {
    throw new Error(
      `E2E_REUSE_API=1 只能复用测试环境 API（${E2E_API_URL} 未返回 X-Uniplate-E2E）。` +
        "请先停止本地 dev:api，或不要设置 E2E_REUSE_API。",
    );
  }
  console.log("✅ 已确认复用中的 API 为测试环境");
}

async function globalSetup(config: FullConfig): Promise<void> {
  await assertReusableApiIsTest();
  // 清理上次运行的测试结果，确保每次运行从干净状态开始
  const shard = process.env["E2E_SHARD_INDEX"];
  // 与 playwright.config.ts 的 outputDir 对齐（相对 config 文件解析）
  const configDir = config.configFile
    ? dirname(config.configFile)
    : process.cwd();
  const testResultsDir = join(
    configDir,
    "test-results",
    shard ? `shard-${shard}` : "",
  );
  if (existsSync(testResultsDir)) {
    rmSync(testResultsDir, { recursive: true, force: true });
    console.log(`🧹 已清理 ${testResultsDir}`);
  }

  console.log("🔍 E2E 测试环境准备中...");
  console.log("   API 和前端服务由 webServer 自动启动，请稍候...");
}

export default globalSetup;
