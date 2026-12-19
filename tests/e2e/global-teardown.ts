/**
 * @file Playwright 全局 Teardown
 *
 * 生命周期：在所有测试文件执行完毕后执行一次。
 * 清理 test-results 中 Playwright 重试后留下的空目录。
 */

import { type FullConfig } from "@playwright/test";
import { readdirSync, rmdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";

/** 递归删除空目录 */
function removeEmptyDirs(dir: string): boolean {
  if (!existsSync(dir)) return false;

  const entries = readdirSync(dir, { withFileTypes: true });
  // 先递归处理子目录
  for (const entry of entries) {
    if (entry.isDirectory()) {
      const fullPath = join(dir, entry.name);
      if (removeEmptyDirs(fullPath)) {
        // 子目录已被删除，从当前列表移除
      }
    }
  }

  // 再次读取检查是否为空
  const remaining = readdirSync(dir);
  if (remaining.length === 0) {
    rmdirSync(dir);
    return true;
  }
  return false;
}

async function globalTeardown(config: FullConfig): Promise<void> {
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
  if (!existsSync(testResultsDir)) return;

  const beforeCount = readdirSync(testResultsDir).filter((name) => {
    const full = join(testResultsDir, name);
    try {
      return readdirSync(full).length === 0;
    } catch {
      return false;
    }
  }).length;

  // 递归清理空目录（保留 debug-logs 等有内容的目录）
  removeEmptyDirs(testResultsDir);

  // 如果根目录也空了，保留它（避免 CI 工具预期目录不存在时出错）
  if (!existsSync(testResultsDir)) {
    console.log("🧹 test-results 已完全清理");
  } else if (beforeCount > 0) {
    console.log(`🧹 已清理 ${beforeCount} 个空目录`);
  }
}

export default globalTeardown;
