/**
 * @file Testcontainers 连接文件契约
 *
 * globalSetup 启动容器后把连接信息写入临时文件，worker 的 setupFiles
 * 再读取该文件。文件路径必须按单次运行隔离：并发进程各自使用自己的
 * 文件，避免连接信息串台或 teardown 误删其它进程仍在使用的文件。
 */

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Vitest globalSetup 通过 project.provide 暴露给 worker 的连接文件键 */
export const TEST_CONNECTION_FILE_KEY = "uniplateTestcontainersConnectionFile";

/** 连接文件内容：成功时是连接串，启动失败时是错误信息 */
export interface TestcontainersConnectionConfig {
  databaseUrl?: string;
  redisUrl?: string;
  error?: string;
}

declare module "vitest" {
  interface ProvidedContext {
    uniplateTestcontainersConnectionFile: string;
  }
}

/**
 * 为单次集成测试运行生成独立的连接文件路径。
 *
 * 同时带进程 PID 与随机 UUID：并发进程不会冲突，同一进程内的重复运行
 * （如 watch 模式或单测连续调用 setup）也不会复用上一次的文件。
 *
 * @returns 位于系统临时目录下的连接文件绝对路径
 */
export function createTestConnectionFilePath(): string {
  return path.join(
    os.tmpdir(),
    `uniplate-testcontainers-connection-${process.pid}-${randomUUID()}.json`,
  );
}

/**
 * 写入连接文件；文件权限仅允许当前用户读写（内容包含数据库凭据）。
 *
 * @param filePath 连接文件路径
 * @param config 连接信息或启动错误
 */
export function writeTestConnectionFile(
  filePath: string,
  config: TestcontainersConnectionConfig,
): void {
  fs.writeFileSync(filePath, JSON.stringify(config), {
    encoding: "utf-8",
    mode: 0o600,
  });
}

/**
 * 删除连接文件；文件已不存在时静默忽略。
 *
 * @param filePath 本次 setup 自己创建的连接文件路径
 */
export function removeTestConnectionFile(filePath: string): void {
  try {
    fs.unlinkSync(filePath);
  } catch {
    /* 文件已不存在或已被清理时忽略 */
  }
}
